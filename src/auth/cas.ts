/**
 * 统一身份认证（CAS / LinkID）登录。
 *
 * 已用真实账号验证通过的流程：
 *   1. GET  /cas/login?service=<青春科大回调>      —— 拿到 SESSION Cookie 与两个隐藏字段
 *        · #login-croypto      本次登录用的 AES 密钥（Base64）
 *        · #login-page-flowkey 表单里的 execution 值
 *   2. POST /cas/login（表单）                      —— 密码用 AES-128-ECB 加密后提交
 *        _eventId=submit & type=UsernamePassword & execution=<flowkey>
 *        & username=<学号> & password=<AES(密码)> & croypto=<key>
 *      → 302 到 service?ticket=ST-xxx
 *   3. GET  service?ticket=ST-xxx                  —— 建立青春科大的 HTTP 会话
 *   4. GET  <api>/cas/client/checkSsoLogin?ticket=ST-xxx&service=<service>
 *      → { success: true, result: { token, userInfo } }
 *
 * 注意两个坑（都踩过）：
 *   · 密码不是明文提交，必须用 croypto 做 AES-128-ECB/PKCS7 再 Base64；
 *   · 换 token 的接口是 **GET + query**，不是 POST JSON，POST 会返回
 *     「请求不支持或者没有权限」。
 */
import { createCipheriv } from 'node:crypto';
import { HttpClient } from '../http/client.ts';
import type { Logger } from '../logger.ts';
import type { YouthUserInfo } from '../youth/client.ts';
import { API_PREFIX, ENDPOINTS } from '../youth/endpoints.ts';

export interface CasLoginOptions {
  /** 青春科大站点根地址 */
  baseUrl: string;
  /** 统一身份认证地址 */
  casBase?: string;
  username: string;
  password: string;
  http?: HttpClient;
  log?: Logger;
}

export interface CasLoginResult {
  token: string;
  userInfo?: YouthUserInfo;
  /** 登录链路各阶段的记录，排障用 */
  trace: string[];
}

export class CasLoginError extends Error {
  override name = 'CasLoginError';
  readonly trace: string[];

  constructor(message: string, trace: string[]) {
    super(message);
    this.trace = trace;
  }
}

/** 青春科大的 CAS 回调地址（也是换 token 时必须提交的 service 值）。 */
export function casServiceUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/login/sc-wisdom-group-learning/`;
}

/** 从登录页 HTML 中取出隐藏字段。 */
export function extractHiddenValue(html: string, id: string): string {
  const re = new RegExp(`id=["']${id}["'][^>]*>([^<]*)<`, 'i');
  return (re.exec(html)?.[1] ?? '').trim();
}

/** 用登录页给出的密钥加密密码：AES-128-ECB + PKCS7，输出 Base64。 */
export function encryptPassword(password: string, croyptoBase64: string): string {
  const key = Buffer.from(croyptoBase64, 'base64');
  if (key.length !== 16 && key.length !== 24 && key.length !== 32) {
    throw new CasLoginError(`登录页给出的密钥长度异常（${key.length} 字节）`, []);
  }
  const cipher = createCipheriv(`aes-${key.length * 8}-ecb`, key, null);
  return Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]).toString('base64');
}

export async function loginViaCas(options: CasLoginOptions): Promise<CasLoginResult> {
  const casBase = (options.casBase ?? 'https://id.ustc.edu.cn').replace(/\/+$/, '');
  const base = options.baseUrl.replace(/\/+$/, '');
  const http = options.http ?? new HttpClient(undefined, options.log);
  const log = options.log;
  const trace: string[] = [];
  const service = casServiceUrl(base);

  // ---- 1. 打开登录页，取 croypto / flowkey ----
  const loginUrl = `${casBase}/cas/login?service=${encodeURIComponent(service)}`;
  const boot = await http.request(loginUrl, { headers: { accept: 'text/html' } });
  trace.push(`GET 登录页 → ${boot.status}`);
  if (!boot.ok) {
    throw new CasLoginError(`统一身份认证登录页返回 HTTP ${boot.status}`, trace);
  }
  const croypto = extractHiddenValue(boot.text, 'login-croypto');
  const flowkey = extractHiddenValue(boot.text, 'login-page-flowkey');
  if (!croypto || !flowkey) {
    throw new CasLoginError(
      '登录页缺少 croypto / flowkey 字段，认证系统可能改版',
      trace,
    );
  }
  trace.push(`取得 croypto(${croypto.length}) 与 flowkey(${flowkey.slice(0, 8)}…)`);

  // ---- 2. 提交表单 ----
  const encPassword = encryptPassword(options.password, croypto);
  const form = new URLSearchParams({
    _eventId: 'submit',
    type: 'UsernamePassword',
    execution: flowkey,
    geolocation: '',
    username: options.username,
    password: encPassword,
    croypto,
  });
  const post = await http.request(loginUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      referer: loginUrl,
      origin: casBase,
    },
    body: form,
    maxRedirects: 0,
  });
  trace.push(`POST 凭据 → ${post.status}`);

  if (post.status === 200) {
    const hint = extractHiddenValue(post.text, 'login-error-msg');
    throw new CasLoginError(
      `账号或密码不正确${hint ? `（${hint}）` : ''}`,
      trace,
    );
  }
  const location = post.headers.get('location');
  if (!location) {
    throw new CasLoginError(`登录后未收到跳转（HTTP ${post.status}）`, trace);
  }
  let ticket: string | undefined;
  try {
    ticket = new URL(location, casBase).searchParams.get('ticket') ?? undefined;
  } catch {
    ticket = undefined;
  }
  if (!ticket) {
    trace.push(`跳转到 ${location.slice(0, 120)}`);
    throw new CasLoginError('未从跳转地址中取得 ticket（可能需要二次验证）', trace);
  }
  trace.push(`取得 ticket ${ticket.slice(0, 12)}…`);

  // ---- 3. 回到青春科大，建立会话 ----
  const landing = await http.request(location, { maxRedirects: 5 });
  trace.push(`访问回调 → ${landing.status}`);

  // ---- 4. 换 token（GET + query，务必带 service）----
  const url = `${base}${API_PREFIX}${ENDPOINTS.checkSsoLogin}?ticket=${encodeURIComponent(
    ticket,
  )}&service=${encodeURIComponent(service)}`;
  const sso = await http.json<{
    success?: boolean;
    message?: string;
    result?: { token?: string; userInfo?: YouthUserInfo };
  }>(url, { headers: { accept: 'application/json' } });

  if (!sso.success || !sso.result?.token) {
    trace.push(`checkSsoLogin：${sso.message ?? '无 token'}`);
    throw new CasLoginError('单点登录成功，但平台未返回 token', trace);
  }
  trace.push('已取得 X-Access-Token');
  log?.debug('CAS 登录成功', { user: sso.result.userInfo?.username });
  return {
    token: sso.result.token,
    ...(sso.result.userInfo ? { userInfo: sso.result.userInfo } : {}),
    trace,
  };
}
