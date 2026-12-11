/**
 * HTTP 接口层（零依赖，node:http 实现）。
 *
 * 目标：让任何需要显示学时的应用只发一个 GET 就能拿到完整学时视图，
 * 既能取结构化 JSON，也能直接取现成的展示文本。
 *
 *   GET /health                     健康检查
 *   GET /api/v1/data                纯数据（不带任何展示文本，推荐给其他程序）
 *   GET /api/v1/summary             数据 + 现成展示文本
 *   GET /api/v1/summary.txt         展示文本（就是你要的那几行）
 *   GET /api/v1/modules/:code       单个模块（d/z/t/m/l 或 德/智/体/美/劳）
 *   POST /api/v1/refresh            强制刷新缓存
 *
 * 也可以给 /api/v1/summary 加 `?format=data` 得到与 /api/v1/data 相同的结果。
 * 若配置了 API_TOKEN，则 /api/* 需要 `Authorization: Bearer <token>`。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { loadConfig, type Config } from '../config.ts';
import type { Logger } from '../logger.ts';
import { CreditService } from '../service.ts';
import {
  formatSummaryCompact,
  formatSummaryText,
  MODULES,
  type CreditSummary,
  type ModuleCode,
} from '../model/credits.ts';
import { LoginError, SessionManager } from '../auth/index.ts';
import { YouthApiError } from '../youth/client.ts';
import { convertSunrun } from '../sunrun/convert.ts';
import { buildSunrunPayload, fetchSunrun, hasSunrunCredentials, SunrunError } from '../sunrun/client.ts';
import type { SummaryProvider } from '../demo.ts';
import { saveStoredToken } from '../setup/token-store.ts';
import { renderSetupPage } from '../setup/page.ts';

export const VERSION = '0.3.0';

export interface ServerDeps {
  config: Config;
  log: Logger;
  service?: SummaryProvider;
  corsOrigins?: string[];
  /** 首次配置页的一次性令牌；不传则不启用配置页 */
  setupToken?: string;
  /** 配置成功后的回调（CLI 的 login 命令靠它退出） */
  onConfigured?: (username: string) => void;
}

/** 是否来自本机（IPv4/IPv6 loopback）。 */
export function isLoopback(req: IncomingMessage): boolean {
  const addr = req.socket.remoteAddress ?? '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/** 读取 JSON 请求体（限制 10 KB）。 */
export async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buf.length;
    if (size > 10 * 1024) throw new Error('请求体过大');
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text === '' ? {} : JSON.parse(text);
}

interface ApiErrorBody {
  error: { code: string; message: string; detail?: string };
}

/** 纯数据响应：原样返回领域模型，不含 text/lines/compact 等展示字段。 */
export function toDataPayload(summary: CreditSummary): CreditSummary {
  return summary;
}

/** 把 summary 包装成「带展示文本」的响应。 */
export function toApiPayload(summary: CreditSummary) {
  return {
    ...summary,
    text: formatSummaryText(summary),
    lines: summary.modules.map((m) => ({
      code: m.code,
      name: m.name,
      approvedThisYear: m.approvedThisYear,
      pending: m.pending,
      enrolledOpen: m.enrolledOpen,
      total: m.total,
    })),
    compact: formatSummaryCompact(summary),
    display: ['德', '智', '体', '美', '劳'].join(''),
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown, cors: string): void {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'access-control-allow-origin': cors,
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  });
  res.end(payload);
}

function sendText(res: ServerResponse, status: number, text: string, cors: string): void {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'access-control-allow-origin': cors,
  });
  res.end(text);
}

function mapError(error: unknown): { status: number; code: string; message: string; detail?: string } {
  if (error instanceof LoginError) {
    return { status: 503, code: 'login_failed', message: error.message, ...(error.detail ? { detail: error.detail } : {}) };
  }
  if (error instanceof YouthApiError) {
    return { status: 502, code: 'upstream_error', message: error.message };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { status: 500, code: 'internal_error', message };
}

export function createApiServer(deps: ServerDeps): Server {
  const log = deps.log;
  let currentConfig = deps.config;
  let currentService: SummaryProvider =
    deps.service ?? new CreditService({ config: currentConfig, log });
  const setupToken = deps.setupToken;
  const onConfigured = deps.onConfigured;
  const cors = deps.corsOrigins?.join(', ') ?? '*';

  const setupUrlFor = (req: IncomingMessage): string | undefined => {
    if (!setupToken) return undefined;
    const host = req.headers.host ?? '127.0.0.1';
    return `http://${host}/setup?t=${setupToken}`;
  };

  const authorized = (req: IncomingMessage): boolean => {
    if (!currentConfig.server.apiToken) return true;
    const header = req.headers.authorization ?? '';
    const m = /^Bearer\s+(.+)$/i.exec(header);
    return m?.[1]?.trim() === currentConfig.server.apiToken;
  };

  return createServer(async (req, res) => {
    const started = Date.now();
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': cors,
        'access-control-allow-headers': 'authorization, content-type',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-max-age': '86400',
      });
      res.end();
      return;
    }

    const finish = (status: number) =>
      log.info(`${method} ${path} → ${status} (${Date.now() - started}ms)`);

    try {
      // ---- 首次配置页（只允许本机访问，且需要一次性令牌）----
      if (path === '/setup') {
        if (!setupToken) {
          sendText(res, 404, '配置页未启用', cors);
          finish(404);
          return;
        }
        if (url.searchParams.get('t') !== setupToken) {
          sendText(res, 403, '配置链接无效，请从终端里打开打印出的地址', cors);
          finish(403);
          return;
        }
        if (!isLoopback(req)) {
          sendText(res, 403, '配置页仅允许本机访问', cors);
          finish(403);
          return;
        }
        const page = renderSetupPage({ token: setupToken, ...(currentConfig.auth.username ? { currentUser: currentConfig.auth.username } : {}) });
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(page);
        finish(200);
        return;
      }

      if (path === '/api/setup/status') {
        sendJson(
          res,
          200,
          {
            ok: true,
            configured: currentConfig.auth.mode !== 'none',
            authSource: currentConfig.authSource,
            ...(currentConfig.auth.username ? { username: currentConfig.auth.username } : {}),
            setupUrl: setupUrlFor(req),
          },
          cors,
        );
        finish(200);
        return;
      }

      if (path === '/api/setup/login' && method === 'POST') {
        if (!setupToken || !isLoopback(req)) {
          sendJson(res, 403, { ok: false, message: '配置接口仅允许本机访问' }, cors);
          finish(403);
          return;
        }
        if (req.headers['x-setup-token'] !== setupToken) {
          sendJson(res, 403, { ok: false, message: '配置令牌无效' }, cors);
          finish(403);
          return;
        }
        let payload: { username?: string; password?: string };
        try {
          payload = (await readJsonBody(req)) as { username?: string; password?: string };
        } catch {
          sendJson(res, 400, { ok: false, message: '请求格式错误' }, cors);
          finish(400);
          return;
        }
        const username = String(payload.username ?? '').trim();
        const password = String(payload.password ?? '');
        if (!username || !password) {
          sendJson(res, 400, { ok: false, message: '学号和密码都不能为空' }, cors);
          finish(400);
          return;
        }
        try {
          const probeConfig: Config = {
            ...currentConfig,
            auth: { mode: 'password', username, password },
            authSource: 'env',
          };
          const probe = new SessionManager({ config: probeConfig, log, useCache: false });
          const session = await probe.refresh();
          // 只保存 token，不把密码落盘：CAS 登录成功后平台会返回 X-Access-Token
          saveStoredToken({
            token: session.token,
            ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}),
            ...(session.userInfo?.username ? { username: session.userInfo.username } : { username }),
            source: 'form',
          });
          // 重新载入配置与业务服务，不用重启进程
          currentConfig = loadConfig({ requireAuth: false });
          currentService = new CreditService({ config: currentConfig, log });
          onConfigured?.(username);
          log.info(`已保存登录 token（密码未存盘）：${username}`);
          sendJson(res, 200, { ok: true, username }, cors);
          finish(200);
          return;
        } catch (error) {
          const message = error instanceof LoginError ? error.message : `登录失败：${(error as Error).message}`;
          sendJson(res, 400, { ok: false, message }, cors);
          finish(400);
          return;
        }
      }

      if (path === '/health') {
        sendJson(
          res,
          200,
          {
            ok: true,
            name: 'SecondClass+',
            version: VERSION,
            uptime: process.uptime(),
            configured: currentConfig.auth.mode !== 'none',
            authSource: currentConfig.authSource,
          },
          cors,
        );
        finish(200);
        return;
      }

      if (path === '/') {
        if (currentConfig.auth.mode === 'none') {
          res.writeHead(302, { location: setupUrlFor(req) ?? '/setup' });
          res.end();
          finish(302);
          return;
        }
        sendJson(res, 200, { ok: true, name: 'SecondClass+', version: VERSION, uptime: process.uptime() }, cors);
        finish(200);
        return;
      }

      if (path.startsWith('/api/') && !authorized(req)) {
        sendJson(res, 401, { error: { code: 'unauthorized', message: '缺少或错误的 API_TOKEN' } }, cors);
        finish(401);
        return;
      }

      // 没配置凭据 / token 过期时，业务接口统一返回可识别的引导，而不是 500
      if (currentConfig.auth.mode === 'none' && path.startsWith('/api/v1/')) {
        sendJson(
          res,
          409,
          {
            error: {
              code: 'credentials_required',
              message: '尚未配置青春科大凭据',
              hint: '运行 npm run login 用浏览器登录一次',
              setupUrl: setupUrlFor(req),
            },
          },
          cors,
        );
        finish(409);
        return;
      }

      if (currentConfig.auth.mode === 'token' && currentConfig.tokenExpired && path.startsWith('/api/v1/')) {
        sendJson(
          res,
          409,
          {
            error: {
              code: 'token_expired',
              message: 'token 已过期（有效期约 7 天）',
              hint: '运行 npm run login 重新登录一次',
            },
          },
          cors,
        );
        finish(409);
        return;
      }

      const service = currentService;
      const refresh = url.searchParams.get('refresh') === '1' || method === 'POST';
      const wantData = url.searchParams.get('format') === 'data';

      // 纯数据出口：只给领域模型，不带任何展示文本
      if (path === '/api/v1/data' || (path === '/api/v1/summary' && wantData)) {
        const summary = await service.getSummary({ refresh });
        sendJson(res, 200, toDataPayload(summary), cors);
        finish(200);
        return;
      }

      if (path === '/api/v1/summary') {
        const summary = await service.getSummary({ refresh });
        sendJson(res, 200, toApiPayload(summary), cors);
        finish(200);
        return;
      }

      if (path === '/api/v1/summary.txt') {
        const summary = await service.getSummary({ refresh });
        sendText(res, 200, formatSummaryText(summary) + '\n', cors);
        finish(200);
        return;
      }

      if (path === '/api/v1/sunrun') {
        if (!hasSunrunCredentials(currentConfig)) {
          sendJson(
            res,
            409,
            {
              error: {
                code: 'sunrun_unavailable',
                message: '没有可用于阳光跑的登录态',
                hint: '运行 `npm run login`（会顺带保存 CAS 会话 Cookie），或 `npm run login -- --password`',
              },
            },
            cors,
          );
          finish(409);
          return;
        }
        try {
          const snapshot = await fetchSunrun(currentConfig, log, { refresh });
          const conversion = convertSunrun(snapshot.runs);
          sendJson(res, 200, buildSunrunPayload(snapshot, conversion), cors);
          finish(200);
        } catch (error) {
          const stage = error instanceof SunrunError ? error.stage : undefined;
          const expired = stage !== undefined && ['oauth', 'token', 'expired', 'credentials'].includes(stage);
          sendJson(
            res,
            502,
            {
              error: {
                code: 'sunrun_error',
                message: (error as Error).message,
                ...(stage ? { detail: stage } : {}),
                ...(expired ? { hint: '阳光跑登录态通常几小时到一天就失效，重新登录：npm run login' } : {}),
              },
            },
            cors,
          );
          finish(502);
        }
        return;
      }

      if (path === '/api/v1/refresh' && method === 'POST') {
        const summary = await service.getSummary({ refresh: true });
        sendJson(res, 200, toApiPayload(summary), cors);
        finish(200);
        return;
      }

      const moduleMatch = /^\/api\/v1\/modules\/([^/]+)$/.exec(path);
      if (moduleMatch?.[1]) {
        const raw = decodeURIComponent(moduleMatch[1]);
        const module = MODULES.find((m) => m.code === raw || m.name === raw);
        if (!module) {
          sendJson(
            res,
            404,
            { error: { code: 'unknown_module', message: `未知模块 ${raw}，可用：d/z/t/m/l 或 德/智/体/美/劳` } },
            cors,
          );
          finish(404);
          return;
        }
        const summary = await service.getSummary({ refresh });
        const found = summary.modules.find((m) => m.code === (module.code as ModuleCode));
        sendJson(res, 200, found ?? null, cors);
        finish(200);
        return;
      }

      sendJson(res, 404, { error: { code: 'not_found', message: `未知路径 ${path}` } }, cors);
      finish(404);
    } catch (error) {
      const mapped = mapError(error);
      const body: ApiErrorBody = {
        error: { code: mapped.code, message: mapped.message, ...(mapped.detail ? { detail: mapped.detail } : {}) },
      };
      log.error(`处理 ${method} ${path} 失败`, mapped.message);
      sendJson(res, mapped.status, body, cors);
      finish(mapped.status);
    }
  });
}

export async function serve(deps: ServerDeps): Promise<Server> {
  const server = createApiServer(deps);
  const { host, port } = deps.config.server;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  const shownHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  deps.log.info(`SecondClass+ 已启动：http://${shownHost}:${port}`);
  if (deps.setupToken) {
    deps.log.info(`  首次配置页：http://${shownHost}:${port}/setup?t=${deps.setupToken}`);
  }
  deps.log.info('  GET  /api/v1/data         纯数据');
  deps.log.info('  GET  /api/v1/summary      数据 + 展示文本');
  deps.log.info('  GET  /api/v1/summary.txt  纯文本');
  deps.log.info('  GET  /health              健康检查');
  return server;
}
