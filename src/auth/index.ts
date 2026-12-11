/**
 * 会话管理：把「拿 token」从业务代码里剥离，并做本地缓存。
 *
 * 凭据来源（按优先级）：
 *   1. YOUTH_TOKEN        —— 浏览器里复制的 X-Access-Token，跳过登录
 *   2. YOUTH_CAS_COOKIE   —— 已登录浏览器的统一身份认证 Cookie，走单点登录换票
 *   3. YOUTH_USERNAME + YOUTH_PASSWORD —— 账号密码自动登录（CAS，已实测可用）
 *
 * token 有效期约 7 天，这里缓存 6 天到 .secondclass/session.json（0600）。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Config } from '../config.ts';
import { HttpClient, HttpError } from '../http/client.ts';
import type { Logger } from '../logger.ts';
import { API_PREFIX, ENDPOINTS } from '../youth/endpoints.ts';
import type { YouthUserInfo } from '../youth/client.ts';
import { CasLoginError, casServiceUrl, loginViaCas } from './cas.ts';
import { stateFile } from '../setup/state-dir.ts';import { parseTokenClaims } from '../core/classify.ts';

export type LoginMethod = 'token' | 'cas' | 'cookie';

export interface Session {
  token: string;
  method: LoginMethod;
  userInfo?: YouthUserInfo;
  acquiredAt: number;
  /** 缓存失效时间（毫秒时间戳） */
  expiresAt: number;
}

export class LoginError extends Error {
  override name = 'LoginError';
  readonly detail?: string;

  constructor(message: string, detail?: string) {
    super(message);
    this.detail = detail;
  }
}

const DEFAULT_TTL_MS = 6 * 24 * 60 * 60 * 1000;

interface CachedSession {
  token: string;
  method: LoginMethod;
  userInfo?: YouthUserInfo;
  acquiredAt: number;
  expiresAt: number;
  username?: string;
}

export interface SessionManagerOptions {
  config: Config;
  http?: HttpClient;
  log?: Logger;
  /** 缓存文件路径，默认 .secondclass/session.json */
  cachePath?: string;
  useCache?: boolean;
}

export class SessionManager {
  private readonly http: HttpClient;
  private readonly log?: Logger;
  private readonly config: Config;
  private readonly cachePath: string;
  private readonly useCache: boolean;
  private cached?: Session;
  private inflight?: Promise<Session>;

  constructor(options: SessionManagerOptions) {
    this.config = options.config;
    this.http = options.http ?? new HttpClient(undefined, options.log);
    this.log = options.log;
    this.cachePath = options.cachePath ?? stateFile('session.json', 'SECONDCLASS_SESSION_FILE');
    this.useCache = options.useCache ?? true;
  }

  get httpClient(): HttpClient {
    return this.http;
  }

  /** 登录返回的用户信息（平台没有对外的 /user/info，只能从这里拿）。 */
  async userInfo(): Promise<Record<string, unknown>> {
    const session = await this.get();
    return (session.userInfo ?? {}) as Record<string, unknown>;
  }

  async get(): Promise<Session> {
    if (this.cached && this.cached.expiresAt > Date.now()) return this.cached;
    const disk = this.useCache ? this.readCache() : undefined;
    if (disk && disk.expiresAt > Date.now()) {
      this.log?.debug('使用本地缓存的会话');
      this.cached = disk;
      return disk;
    }
    return this.refresh();
  }

  /** 强制重新登录（token 失效时调用）。 */
  async refresh(): Promise<Session> {
    if (this.inflight) return this.inflight;
    this.inflight = this.login().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  invalidate(): void {
    this.cached = undefined;
    if (this.useCache) {
      try {
        rmSync(this.cachePath, { force: true });
      } catch {
        /* 缓存删不掉不影响主流程 */
      }
    }
  }

  private async login(): Promise<Session> {
    const { auth } = this.config;

    if (auth.mode === 'none') {
      throw new LoginError(
        '还没有配置青春科大凭据',
        '运行 `npm run login` 用浏览器登录一次（密码不经过本项目），或直接在 .env 里填写 YOUTH_USERNAME / YOUTH_PASSWORD。',
      );
    }

    if (auth.mode === 'token' && this.config.tokenExpired) {
      throw new LoginError(
        'token 已过期（有效期约 7 天）',
        '运行 `npm run login` 重新登录一次即可。',
      );
    }

    if (auth.mode === 'token' && auth.token) {
      this.log?.info('使用 token 直接鉴权');
      // 平台的成绩单/报名接口必须带 userId，否则会返回「仅可查询本人成绩单信息」。
      // 没有密码登录时唯一的身份来源就是 JWT 载荷里的 username，这里必须解出来。
      const claims = parseTokenClaims(auth.token);
      const expMs = claims?.exp ? claims.exp * 1000 : undefined;
      const ttl = expMs ? Math.max(0, Math.min(DEFAULT_TTL_MS, expMs - Date.now())) : DEFAULT_TTL_MS;
      const session: Session = {
        token: auth.token,
        method: 'token',
        ...(claims?.username
          ? { username: claims.username, userInfo: { username: claims.username } }
          : {}),
        acquiredAt: Date.now(),
        expiresAt: Date.now() + ttl,
      };
      this.save(session);
      return session;
    }

    const failures: string[] = [];

    if (auth.casCookie) {
      try {
        const session = await this.loginViaCookie(auth.casCookie);
        this.save(session);
        return session;
      } catch (error) {
        failures.push(`Cookie 会话：${(error as Error).message}`);
      }
    }

    if (auth.username && auth.password) {
      try {
        const cas = await loginViaCas({
          baseUrl: this.config.baseUrl,
          username: auth.username.toUpperCase(),
          password: auth.password,
          http: this.http,
          ...(this.log ? { log: this.log } : {}),
        });
        const session: Session = {
          token: cas.token,
          method: 'cas',
          ...(cas.userInfo ? { userInfo: cas.userInfo } : {}),
          acquiredAt: Date.now(),
          expiresAt: Date.now() + DEFAULT_TTL_MS,
        };
        this.save(session);
        return session;
      } catch (error) {
        const trace = error instanceof CasLoginError ? error.trace.join(' / ') : '';
        failures.push(`统一身份认证：${(error as Error).message}${trace ? `（${trace}）` : ''}`);
      }
    }

    throw new LoginError(
      '登录青春科大失败。',
      [
        ...failures,
        '',
        '排错建议：',
        '  1) 浏览器登录后复制请求头 X-Access-Token 填到 .env 的 YOUTH_TOKEN；',
        '  2) 运行 npm run probe 查看各接口原始响应。',
      ].join('\n'),
    );
  }

  /** 用浏览器里已有的统一身份认证 Cookie 走一遍单点登录。 */
  private async loginViaCookie(cookie: string): Promise<Session> {
    this.http.jar.loadSeed(cookie);
    const service = casServiceUrl(this.config.baseUrl);
    const loginUrl = `https://id.ustc.edu.cn/cas/login?service=${encodeURIComponent(service)}`;
    const res = await this.http.request(loginUrl, { maxRedirects: 10 });
    const ticket = new URL(res.url).searchParams.get('ticket');
    if (!ticket) {
      throw new LoginError('Cookie 已失效：单点登录未跳回带 ticket 的地址');
    }
    return this.exchangeTicket(ticket, service, 'cookie');
  }

  /** ticket → X-Access-Token（GET + query，带 service）。 */
  private async exchangeTicket(ticket: string, service: string, method: LoginMethod): Promise<Session> {
    const url = `${this.config.baseUrl}${API_PREFIX}${ENDPOINTS.checkSsoLogin}?ticket=${encodeURIComponent(
      ticket,
    )}&service=${encodeURIComponent(service)}`;
    const res = await this.http.json<{
      success?: boolean;
      message?: string;
      result?: { token?: string; userInfo?: YouthUserInfo };
    }>(url, { headers: { accept: 'application/json' } });
    if (!res.success || !res.result?.token) {
      throw new LoginError(res.message ?? '票据换取 token 失败');
    }
    return {
      token: res.result.token,
      method,
      ...(res.result.userInfo ? { userInfo: res.result.userInfo } : {}),
      acquiredAt: Date.now(),
      expiresAt: Date.now() + DEFAULT_TTL_MS,
    };
  }

  private readCache(): Session | undefined {
    try {
      if (!existsSync(this.cachePath)) return undefined;
      const raw = JSON.parse(readFileSync(this.cachePath, 'utf8')) as CachedSession;
      if (!raw.token) return undefined;
      return {
        token: raw.token,
        method: raw.method ?? 'token',
        ...(raw.userInfo ? { userInfo: raw.userInfo } : {}),
        acquiredAt: raw.acquiredAt ?? 0,
        expiresAt: raw.expiresAt ?? 0,
      };
    } catch {
      return undefined;
    }
  }

  private save(session: Session): void {
    this.cached = session;
    if (!this.useCache) return;
    try {
      mkdirSync(dirname(this.cachePath), { recursive: true, mode: 0o700 });
      const payload: CachedSession = {
        token: session.token,
        method: session.method,
        ...(session.userInfo ? { userInfo: session.userInfo } : {}),
        acquiredAt: session.acquiredAt,
        expiresAt: session.expiresAt,
        ...(this.config.auth.username ? { username: this.config.auth.username } : {}),
      };
      writeFileSync(this.cachePath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
      try {
        chmodSync(this.cachePath, 0o600);
      } catch {
        /* Windows 上 chmod 语义有限 */
      }
    } catch (error) {
      this.log?.warn('会话缓存写入失败（不影响本次运行）', (error as Error).message);
    }
  }

  /** 退登：清理缓存并调用平台 logout（失败可忽略）。 */
  async logout(): Promise<void> {
    const session = this.cached;
    this.invalidate();
    if (!session) return;
    try {
      await this.http.request(`${this.config.baseUrl}${API_PREFIX}${ENDPOINTS.logout}`, {
        method: 'POST',
        headers: { 'X-Access-Token': session.token, 'content-type': 'application/json;charset=UTF-8' },
        body: '{}',
      });
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
    }
  }
}
