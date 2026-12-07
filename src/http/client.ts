/**
 * 带 Cookie 维护、手动重定向与超时重试的 HTTP 客户端。
 *
 * 之所以不用 fetch 的 redirect: 'follow'：CAS 登录链路里有多次 302，
 * 且每一步都会 Set-Cookie，只有手动跟随时才能把 Cookie 准确写回。
 */
import { CookieJar } from './cookie-jar.ts';
import type { Logger } from '../logger.ts';

export interface HttpResponse {
  status: number;
  ok: boolean;
  url: string;
  headers: Headers;
  text: string;
}

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | URLSearchParams;
  /** 最多跟随几次重定向，默认 8 */
  maxRedirects?: number;
  timeoutMs?: number;
  /** 网络错误/5xx 的重试次数，默认 2 */
  retries?: number;
}

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 SecondClassPlus/0.1';

export class HttpError extends Error {
  override name = 'HttpError';
  readonly status: number;
  readonly url: string;
  readonly body?: string;

  constructor(message: string, status: number, url: string, body?: string) {
    super(message);
    this.status = status;
    this.url = url;
    this.body = body;
  }
}

export class HttpClient {
  readonly jar: CookieJar;
  private readonly log?: Logger;
  private readonly userAgent: string;

  constructor(jar: CookieJar = new CookieJar(), log?: Logger, userAgent: string = DEFAULT_UA) {
    this.jar = jar;
    this.log = log;
    this.userAgent = userAgent;
  }

  async request(url: string, options: RequestOptions = {}): Promise<HttpResponse> {
    const retries = options.retries ?? 2;
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await this.follow(url, options);
      } catch (error) {
        lastError = error;
        const retriable =
          !(error instanceof HttpError) || (error.status >= 500 && error.status <= 599);
        if (!retriable || attempt === retries) break;
        const delay = 300 * 2 ** attempt;
        this.log?.warn(`请求失败，${delay}ms 后重试（第 ${attempt + 1} 次）：${url}`, String(error));
        await new Promise((r) => setTimeout(r, delay));
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  private async follow(startUrl: string, options: RequestOptions): Promise<HttpResponse> {
    const maxRedirects = options.maxRedirects ?? 8;
    const timeoutMs = options.timeoutMs ?? 15_000;
    let url = startUrl;
    let method = (options.method ?? 'GET').toUpperCase();
    let body = options.body;

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const headers: Record<string, string> = {
        'user-agent': this.userAgent,
        accept: 'application/json, text/plain, */*',
        'accept-language': 'zh-CN,zh;q=0.9',
        ...options.headers,
      };
      const cookie = this.jar.header(url);
      if (cookie) headers.cookie = cookie;
      if (body !== undefined && !('content-type' in headers)) {
        headers['content-type'] =
          body instanceof URLSearchParams ? 'application/x-www-form-urlencoded;charset=UTF-8' : 'application/json;charset=UTF-8';
      }

      const response = await fetch(url, {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : body,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });

      const setCookie = response.headers.getSetCookie?.() ?? [];
      if (setCookie.length > 0) this.jar.store(setCookie, url);

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        // 不跟随（maxRedirects=0）或缺少 Location 时，原样返回重定向响应，
        // 由调用方自己决定怎么处理（CAS 换票就依赖这一点读 Location）。
        if (!location || hop >= maxRedirects) return this.toResponse(response, url);
        const next = new URL(location, url).toString();
        this.log?.debug(`重定向 ${response.status} → ${next}`);
        url = next;
        // 302/303 一律降级为 GET；307/308 保留方法与 body
        if (response.status === 301 || response.status === 302 || response.status === 303) {
          method = 'GET';
          body = undefined;
        }
        continue;
      }

      return this.toResponse(response, url);
    }
    throw new HttpError(`重定向次数过多：${startUrl}`, 0, startUrl);
  }

  private async toResponse(response: Response, url: string): Promise<HttpResponse> {
    const text = await response.text();
    return {
      status: response.status,
      ok: response.ok,
      url,
      headers: response.headers,
      text,
    };
  }

  /** 发送请求并解析 JSON；非 2xx 抛 HttpError。 */
  async json<T>(url: string, options: RequestOptions = {}): Promise<T> {
    const res = await this.request(url, options);
    if (!res.ok) {
      throw new HttpError(`HTTP ${res.status} ${res.url}`, res.status, res.url, res.text.slice(0, 500));
    }
    return parseJson<T>(res.text, res.url);
  }
}

/** 容错的 JSON 解析：上游偶发返回 BOM 或前后空白。 */
export function parseJson<T>(text: string, url = ''): T {
  const cleaned = text.replace(/^\uFEFF/, '').trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch (error) {
    throw new HttpError(
      `响应不是合法 JSON（${url}）：${(error as Error).message}`,
      0,
      url,
      cleaned.slice(0, 500),
    );
  }
}
