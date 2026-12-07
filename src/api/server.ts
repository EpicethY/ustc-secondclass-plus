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
import type { Config } from '../config.ts';
import type { Logger } from '../logger.ts';
import { CreditService } from '../service.ts';
import {
  formatSummaryCompact,
  formatSummaryText,
  MODULES,
  type CreditSummary,
  type ModuleCode,
} from '../model/credits.ts';
import { LoginError } from '../auth/index.ts';
import { YouthApiError } from '../youth/client.ts';
import type { SummaryProvider } from '../demo.ts';

export const VERSION = '0.1.0';

export interface ServerDeps {
  config: Config;
  log: Logger;
  service?: SummaryProvider;
  corsOrigins?: string[];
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
  const { config, log } = deps;
  const service = deps.service ?? new CreditService({ config, log });
  const cors = deps.corsOrigins?.join(', ') ?? '*';

  const authorized = (req: IncomingMessage): boolean => {
    if (!config.server.apiToken) return true;
    const header = req.headers.authorization ?? '';
    const m = /^Bearer\s+(.+)$/i.exec(header);
    return m?.[1]?.trim() === config.server.apiToken;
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
      if (path === '/health' || path === '/') {
        sendJson(res, 200, { ok: true, name: 'SecondClass+', version: VERSION, uptime: process.uptime() }, cors);
        finish(200);
        return;
      }

      if (path.startsWith('/api/') && !authorized(req)) {
        sendJson(res, 401, { error: { code: 'unauthorized', message: '缺少或错误的 API_TOKEN' } }, cors);
        finish(401);
        return;
      }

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
  deps.log.info(`SecondClass+ 已启动：http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`);
  deps.log.info('  GET  /api/v1/summary      完整学时视图');
  deps.log.info('  GET  /api/v1/summary.txt  展示文本');
  deps.log.info('  GET  /health              健康检查');
  return server;
}
