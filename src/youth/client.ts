/**
 * 青春科大 API 客户端：负责鉴权头、响应解包与错误归一化。
 *
 * 平台返回统一信封：{ success, code, message, result, timestamp }。
 * 这里把它压平成业务数据，并把「token 失效」翻译成 AuthExpiredError，
 * 好让上层决定是否重新登录。
 */
import { HttpClient, HttpError } from '../http/client.ts';
import type { Logger } from '../logger.ts';
import { API_PREFIX } from './endpoints.ts';

export interface ApiEnvelope<T> {
  success?: boolean;
  code?: number;
  message?: string;
  result?: T;
  timestamp?: number;
}

export class YouthApiError extends Error {
  override name = 'YouthApiError';
  readonly path: string;
  readonly code?: number;

  constructor(message: string, path: string, code?: number) {
    super(message);
    this.path = path;
    this.code = code;
  }
}

/** token 过期 / 未登录，需要重新走登录流程。 */
export class AuthExpiredError extends YouthApiError {
  override name = 'AuthExpiredError';
}

const AUTH_HINTS = [/token/i, /登录/i, /未授权/i, /401/, /403/];

function looksLikeAuthFailure(message: string, code?: number): boolean {
  if (code === 401 || code === 403) return true;
  return AUTH_HINTS.some((re) => re.test(message));
}

export interface YouthUserInfo {
  username?: string;
  realname?: string;
  avatar?: string;
  college?: string;
  sex?: string;
  birthday?: string;
  [key: string]: unknown;
}

export interface YouthClientOptions {
  baseUrl: string;
  token: string;
  http?: HttpClient;
  log?: Logger;
}

export class YouthClient {
  readonly http: HttpClient;
  private token: string;
  private readonly baseUrl: string;
  private readonly log?: Logger;

  constructor(options: YouthClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.http = options.http ?? new HttpClient(undefined, options.log);
    this.log = options.log;
  }

  get currentToken(): string {
    return this.token;
  }

  /** 更换 token（重新登录后调用）。 */
  setToken(token: string): void {
    this.token = token;
  }

  buildUrl(path: string, query?: Record<string, string | number | boolean | undefined>): string {
    const url = new URL(`${this.baseUrl}${API_PREFIX}${path.startsWith('/') ? path : '/' + path}`);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    }
    return url.toString();
  }

  private headers(): Record<string, string> {
    return {
      'X-Access-Token': this.token,
      'content-type': 'application/json;charset=UTF-8',
      accept: 'application/json',
    };
  }

  async get<T>(path: string, query?: Record<string, string | number | boolean | undefined>): Promise<T> {
    const url = this.buildUrl(path, query);
    this.log?.debug(`GET ${path}`);
    const raw = await this.http.json<ApiEnvelope<T>>(url, { headers: this.headers() });
    return this.unwrap(raw, path);
  }

  async post<T>(path: string, body: unknown = {}): Promise<T> {
    const url = this.buildUrl(path);
    this.log?.debug(`POST ${path}`);
    let raw: ApiEnvelope<T>;
    try {
      raw = await this.http.json<ApiEnvelope<T>>(url, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
      });
    } catch (error) {
      if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
        throw new AuthExpiredError(`鉴权失败（HTTP ${error.status}）`, path, error.status);
      }
      throw error;
    }
    return this.unwrap(raw, path);
  }

  private unwrap<T>(raw: ApiEnvelope<T>, path: string): T {
    if (raw === null || typeof raw !== 'object') {
      throw new YouthApiError('上游返回了非对象响应', path);
    }
    if (raw.success === false) {
      const message = raw.message ?? '平台返回失败';
      if (looksLikeAuthFailure(message, raw.code)) {
        throw new AuthExpiredError(message, path, raw.code);
      }
      throw new YouthApiError(message, path, raw.code);
    }
    return (raw.result ?? (raw as unknown)) as T;
  }
}
