/**
 * 最小可用的 Cookie Jar。
 *
 * CAS 登录是一条「重定向链 + Set-Cookie」的流程，必须自己维护 Cookie 才能
 * 把 SESSION / CASTGC 一路带到青春科大的回调地址。这里只实现服务端登录需要的
 * 部分：按域/路径匹配、过期淘汰、序列化为 Cookie 头。
 */

export interface Cookie {
  name: string;
  value: string;
  domain?: string;
  path: string;
  /** epoch ms，undefined 表示会话 Cookie */
  expiresAt?: number;
  secure?: boolean;
  httpOnly?: boolean;
}

function normalizeDomain(domain: string): string {
  return domain.replace(/^\./, '').toLowerCase();
}

/** 简化域匹配：host 等于域，或为域的子域。 */
function domainMatches(host: string, cookieDomain?: string): boolean {
  if (!cookieDomain) return true;
  const d = normalizeDomain(cookieDomain);
  const h = host.toLowerCase();
  return h === d || h.endsWith('.' + d);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (cookiePath === '/' || requestPath === cookiePath) return true;
  return requestPath.startsWith(cookiePath.endsWith('/') ? cookiePath : cookiePath + '/');
}

/** 解析单条 Set-Cookie。 */
export function parseSetCookie(header: string, host: string): Cookie | undefined {
  const parts = header.split(';');
  const pair = parts.shift();
  if (!pair) return undefined;
  const eq = pair.indexOf('=');
  if (eq <= 0) return undefined;
  const cookie: Cookie = {
    name: pair.slice(0, eq).trim(),
    value: pair.slice(eq + 1).trim(),
    path: '/',
  };
  let maxAge: number | undefined;
  for (const attr of parts) {
    const [rawK, ...rest] = attr.split('=');
    const k = (rawK ?? '').trim().toLowerCase();
    const v = rest.join('=').trim();
    if (k === 'domain' && v) cookie.domain = v;
    else if (k === 'path' && v) cookie.path = v;
    else if (k === 'secure') cookie.secure = true;
    else if (k === 'httponly') cookie.httpOnly = true;
    else if (k === 'max-age' && v) maxAge = Number(v);
    else if (k === 'expires' && v) {
      const ts = Date.parse(v);
      if (Number.isFinite(ts)) cookie.expiresAt = ts;
    }
  }
  if (maxAge !== undefined && Number.isFinite(maxAge)) {
    cookie.expiresAt = maxAge <= 0 ? 0 : Date.now() + maxAge * 1000;
  }
  if (!cookie.domain) cookie.domain = host;
  return cookie;
}

export class CookieJar {
  private cookies: Cookie[] = [];

  constructor(seed?: string) {
    if (seed) this.loadSeed(seed);
  }

  /** 从 `a=1; b=2` 形式的字符串预置 Cookie（用于 YOUTH_CAS_COOKIE）。 */
  loadSeed(raw: string): void {
    for (const chunk of raw.split(';')) {
      const eq = chunk.indexOf('=');
      if (eq <= 0) continue;
      this.cookies.push({
        name: chunk.slice(0, eq).trim(),
        value: chunk.slice(eq + 1).trim(),
        path: '/',
      });
    }
  }

  /** 记录一次响应的全部 Set-Cookie。 */
  store(setCookieHeaders: string[], url: string): void {
    const host = new URL(url).hostname;
    for (const header of setCookieHeaders) this.storeOne(header, host);
  }

  storeOne(header: string, host: string): void {
    const cookie = parseSetCookie(header, host);
    if (!cookie) return;
    this.cookies = this.cookies.filter(
      (c) => !(c.name === cookie.name && normalizeDomain(c.domain ?? '') === normalizeDomain(cookie.domain ?? '')),
    );
    if (cookie.expiresAt !== undefined && cookie.expiresAt <= Date.now()) return;
    this.cookies.push(cookie);
  }

  /** 生成某个 URL 对应的 Cookie 请求头；没有可用 Cookie 时返回 undefined。 */
  header(url: string): string | undefined {
    const u = new URL(url);
    const now = Date.now();
    this.cookies = this.cookies.filter((c) => c.expiresAt === undefined || c.expiresAt > now);
    const matched = this.cookies.filter(
      (c) => domainMatches(u.hostname, c.domain) && pathMatches(u.pathname || '/', c.path),
    );
    if (matched.length === 0) return undefined;
    return matched.map((c) => `${c.name}=${c.value}`).join('; ');
  }

  get(name: string): Cookie | undefined {
    return this.cookies.find((c) => c.name === name);
  }

  /**
   * 导出某个 URL 下会带上的 Cookie（`{name: value}`）。
   * 登录成功后用它把 CAS 会话存下来，阳光跑抓取就能复用，不必再要密码。
   */
  toRecord(url: string): Record<string, string> {
    const header = this.header(url);
    if (!header) return {};
    const out: Record<string, string> = {};
    for (const pair of header.split(';')) {
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      out[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    }
    return out;
  }

  /** 供调试输出，不包含值，避免日志泄漏凭据。 */
  names(): string[] {
    return this.cookies.map((c) => c.name);
  }
}
