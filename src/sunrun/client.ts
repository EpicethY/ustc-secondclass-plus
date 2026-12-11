/**
 * 阳光跑数据抓取（智慧体测 / tc.ustc.edu.cn）。
 *
 * 链路（已实测）：
 *   1. 用统一身份认证账号建立 CAS 会话（复用 src/auth/cas.ts）；
 *   2. 走 CAS OAuth2 授权码：authorize → code → /sunshine/login/ustc/loginRedirect → 内部 code；
 *   3. POST /sunshine/login/getTokenByCode 换 SPE-TOKEN（JWT，后续请求放 SPE-TOKEN 头）；
 *   4. POST /sunshine/h5/studentTask/listStudentTask 拿任务；
 *   5. POST /sunshine/h5/studentHome/getRunningRecord（period=3 学期）拿逐次跑步记录。
 *
 * 只读：不报名、不打卡，也不碰跑步任务本身。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Config } from '../config.ts';
import { HttpClient } from '../http/client.ts';
import type { Logger } from '../logger.ts';
import { loginViaCas } from '../auth/cas.ts';
import { formatSunrunExtra, type SunrunConversion, type SunrunRun } from './convert.ts';
import { loadStoredToken } from '../setup/token-store.ts';
import { stateFile } from '../setup/state-dir.ts';

const TC = 'https://tc.ustc.edu.cn';
/** 阳光跑的 CAS OAuth2 授权地址（登录时可让浏览器直接走这条链）。 */
export const SUNRUN_AUTHORIZE_URL =
  'https://id.ustc.edu.cn/cas/oauth2.0/authorize?response_type=code&client_id=ZHTZCSXT&redirect_uri=' +
  encodeURIComponent('https://tc.ustc.edu.cn/sunshine/login/ustc/loginRedirect');

const DEFAULT_AUTHORIZE = SUNRUN_AUTHORIZE_URL;

export interface SunrunSnapshot {
  taskId?: string;
  taskName?: string;
  startDate?: string;
  endDate?: string;
  runs: SunrunRun[];
  totalDistanceKm: number;
  studentName?: string;
  /** 抓取时间（ISO），便于调用方判断新鲜度 */
  fetchedAt?: string;
}

/**
 * 把一次抓取结果整理成稳定的对外结构（HTTP 接口与 summary 共用）。
 * 纯函数，便于单测。
 */
export function buildSunrunPayload(snapshot: SunrunSnapshot, conversion: SunrunConversion) {
  return {
    ok: true as const,
    task: {
      id: snapshot.taskId ?? null,
      name: snapshot.taskName ?? null,
      startDate: snapshot.startDate ?? null,
      endDate: snapshot.endDate ?? null,
    },
    ...(snapshot.studentName ? { student: { name: snapshot.studentName } } : {}),
    runs: snapshot.runs,
    totals: {
      runs: conversion.totalRuns,
      distanceKm: snapshot.totalDistanceKm,
      countedRuns: conversion.countedRuns,
      countedKm: conversion.countedKm,
    },
    conversion: {
      hours: conversion.hours,
      remainderKm: conversion.remainderKm,
      kmToNextHour: conversion.kmToNextHour,
      freeRuns: conversion.freeRuns,
      kmPerHour: conversion.kmPerHour,
      rule: `第 ${conversion.freeRuns + 1} 次起，每 ${conversion.kmPerHour} km 记 1 体学时`,
    },
    text: formatSunrunExtra(conversion),
    fetchedAt: snapshot.fetchedAt ?? null,
  };
}

/** 阳光跑登录态失效时给用户的建议（平台侧有效期很短，通常是几小时到一天）。 */
export const SUNRUN_RELOGIN_HINT =
  '阳光跑登录态已失效（平台侧有效期很短，通常几小时到一天），请重新登录：npm run login（或直接运行 secondclass-plus login）';

export class SunrunError extends Error {
  override name = 'SunrunError';
  readonly stage: string;
  constructor(message: string, stage: string) {
    super(message);
    this.stage = stage;
  }
}

interface CachePayload {
  token: string;
  expiresAt: number;
  taskId?: string;
}

/** 缓存文件放在用户目录（~/.secondclass/sunrun-cache.json） */
function cachePath(): string {
  return stateFile('sunrun-cache.json', 'SECONDCLASS_SUNRUN_CACHE');
}

function loadCache(): CachePayload | undefined {
  try {
    const path = cachePath();
    if (!existsSync(path)) return undefined;
    const raw = JSON.parse(readFileSync(path, 'utf8')) as CachePayload;
    if (!raw.token || !raw.expiresAt) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

function saveCache(payload: CachePayload): void {
  try {
    const path = cachePath();
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  } catch {
    /* 缓存写不了不影响主流程 */
  }
}

/** JWT 过期时间（毫秒）；解析失败时回退 1 小时。 */
function tokenExpiry(token: string): number {
  try {
    const payload = token.split('.')[1];
    if (!payload) return Date.now() + 3600_000;
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp?: number };
    return typeof json.exp === 'number' ? json.exp * 1000 : Date.now() + 3600_000;
  } catch {
    return Date.now() + 3600_000;
  }
}

async function request(json: { method: string; path: string; body?: unknown; token?: string; http: HttpClient; withSession?: boolean }) {
  const { http, method, path, body, token } = json;
  const headers: Record<string, string> = {
    'content-type': 'application/json;charset=UTF-8',
    CURRENT_UA: 'he-web',
  };
  if (token) headers['SPE-TOKEN'] = token;
  const res = await http.request(TC + path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    maxRedirects: 0,
  });
  let parsed: { code?: number; message?: string; data?: unknown };
  try {
    parsed = JSON.parse(res.text) as typeof parsed;
  } catch {
    throw new SunrunError(`阳光跑接口返回非 JSON（${path}）：${res.text.slice(0, 80)}`, 'bad-response');
  }
  return parsed;
}

/** 是否具备抓取条件：学号密码，或浏览器登录留下的 CAS 会话 Cookie。 */
export function hasSunrunCredentials(config: Config): boolean {
  if (config.auth.username && config.auth.password) return true;
  if (config.auth.casCookie) return true;
  return Boolean(loadStoredToken()?.casCookies);
}

/** 用 CAS 账号换一个 SPE-TOKEN。 */
async function loginSunshine(config: Config, log?: Logger): Promise<CachePayload> {
  const { username, password } = config.auth;
  // 浏览器登录会顺带存下统一身份认证会话 Cookie，有它就不用密码
  const storedCookies = loadStoredToken()?.casCookies;
  const casCookies: Record<string, string> | undefined =
    storedCookies ??
    (config.auth.casCookie
      ? Object.fromEntries(
          config.auth.casCookie
            .split(';')
            .map((pair) => pair.trim())
            .filter((pair) => pair.includes('='))
            .map((pair) => {
              const eq = pair.indexOf('=');
              return [pair.slice(0, eq).trim(), pair.slice(eq + 1).trim()];
            }),
        )
      : undefined);
  if (!(username && password) && !casCookies) {
    throw new SunrunError(
      '阳光跑需要登录态：重新跑一次 `npm run login`（会顺带保存 CAS 会话 Cookie），或改用 `npm run login -- --password` 保存密码；也可以用 --sunrun 文件',
      'credentials',
    );
  }

  const http = new HttpClient();
  if (username && password) {
    // 1. 建立 CAS 会话
    await loginViaCas({
      baseUrl: config.baseUrl,
      username,
      password,
      http,
      ...(log ? { log } : {}),
    });
  } else if (casCookies) {
    // 只有浏览器登录留下的 CAS 会话 Cookie 时，直接塞进 Cookie Jar（id.ustc.edu.cn 生效）
    for (const [name, value] of Object.entries(casCookies)) {
      http.jar.store([`${name}=${value}; Path=/`], 'https://id.ustc.edu.cn');
    }
    log?.debug(`阳光跑：使用浏览器登录留下的 CAS 会话 Cookie（${Object.keys(casCookies).length} 个）`);
  }

  // 2. OAuth 授权码
  const authorize = process.env.SUNRUN_AUTHORIZE ?? DEFAULT_AUTHORIZE;
  let url = authorize;
  let oauthCode: string | undefined;
  for (let hop = 0; hop < 10 && url; hop++) {
    const res = await http.request(url, { maxRedirects: 0 });
    const location = res.headers.get('location');
    if (!location) break;
    url = location.startsWith('http') ? location : new URL(location, url).href;
    if (url.includes('/sunshine/login/ustc/loginRedirect?code=')) {
      oauthCode = new URL(url).searchParams.get('code') ?? undefined;
      break;
    }
  }
  if (!oauthCode) throw new SunrunError('没能拿到 CAS 授权码。' + SUNRUN_RELOGIN_HINT, 'oauth');

  // 3. loginRedirect 换内部 code
  const redirect = await http.request(
    `${TC}/sunshine/login/ustc/loginRedirect?code=${encodeURIComponent(oauthCode)}`,
    { maxRedirects: 5 },
  );
  const inner = /[?/#]code=([0-9a-zA-Z-]{16,})/.exec(redirect.url)?.[1] ?? oauthCode;

  // 4. 换 SPE-TOKEN
  const exchanged = await request({ http, method: 'POST', path: '/sunshine/login/getTokenByCode', body: { code: inner } });
  const token = typeof exchanged.data === 'string' ? exchanged.data : undefined;
  if (!token?.startsWith('eyJ')) {
    throw new SunrunError(`换 token 失败：${exchanged.message ?? exchanged.code ?? '未知错误'}`, 'token');
  }
  // 保存前把 http 会话留在闭包里没必要，token 自身足够调用后续接口
  saveCache({ token, expiresAt: tokenExpiry(token) });
  return { token, expiresAt: tokenExpiry(token) };
}

/**
 * 用浏览器登录时拿到的授权码直接换 SPE-TOKEN 并缓存。
 *
 * 为什么需要这个：CAS 会话 Cookie 在服务端复用时不一定被认（浏览器侧的会话可能不可移植），
 * 而登录那一刻浏览器里的会话一定是有效的——所以在登录流程里顺手把阳光跑也授权掉。
 */
export async function exchangeSunrunCode(code: string, log?: Logger): Promise<{ token: string; expiresAt: number }> {
  const http = new HttpClient();
  // 浏览器里可能停在 loginRedirect（拿到 OC- 授权码），也可能已经被服务端 302 到 H5
  // （此时手上的已经是内部 code）。只有前者需要再走一次 loginRedirect。
  const isOauthCode = code.startsWith('OC-');
  const inner = isOauthCode
    ? (/[?/#]code=([0-9a-zA-Z-]{16,})/.exec(
        (
          await http.request(`${TC}/sunshine/login/ustc/loginRedirect?code=${encodeURIComponent(code)}`, {
            maxRedirects: 5,
          })
        ).url,
      )?.[1] ?? code)
    : code;
  const exchanged = await request({ http, method: 'POST', path: '/sunshine/login/getTokenByCode', body: { code: inner } });
  const token = typeof exchanged.data === 'string' ? exchanged.data : undefined;
  if (!token?.startsWith('eyJ')) {
    throw new SunrunError(`换 token 失败：${exchanged.message ?? exchanged.code ?? '未知错误'}`, 'token');
  }
  const expiresAt = tokenExpiry(token);
  saveCache({ token, expiresAt });
  log?.debug('阳光跑登录态已缓存');
  return { token, expiresAt };
}

async function withToken<T>(config: Config, log: Logger | undefined, run: (http: HttpClient, token: string) => Promise<T>): Promise<T> {
  const cached = loadCache();
  const http = new HttpClient();
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    try {
      return await run(http, cached.token);
    } catch (error) {
      if (!(error instanceof SunrunError) || error.stage !== 'expired') throw error;
    }
  }
  const fresh = await loginSunshine(config, log);
  return run(http, fresh.token);
}

/** 进程内缓存，避免 summary 与 /api/v1/sunrun 轮番重复抓取。 */
let snapshotCache: { at: number; data: SunrunSnapshot } | undefined;

/** 拉取逐次跑步记录（学期内）。默认 5 分钟内复用上次结果。 */
export async function fetchSunrun(
  config: Config,
  log?: Logger,
  options: { maxAgeMs?: number; refresh?: boolean } = {},
): Promise<SunrunSnapshot> {
  const maxAge = options.maxAgeMs ?? 5 * 60 * 1000;
  if (!options.refresh && snapshotCache && Date.now() - snapshotCache.at < maxAge) {
    return snapshotCache.data;
  }
  const snapshot = await fetchSunrunUncached(config, log);
  snapshotCache = { at: Date.now(), data: snapshot };
  return snapshot;
}

function fetchSunrunUncached(config: Config, log?: Logger): Promise<SunrunSnapshot> {
  return withToken(config, log, async (http, token) => {
    const tasks = await request({ http, method: 'POST', path: '/sunshine/h5/studentTask/listStudentTask', body: {}, token });
    if (tasks.code === 990002) throw new SunrunError(SUNRUN_RELOGIN_HINT, 'expired');
    const list = Array.isArray(tasks.data) ? (tasks.data as Record<string, unknown>[]) : [];
    const task = list[0];
    if (!task) throw new SunrunError('没有查到阳光跑任务（本学期可能还没开始）', 'no-task');

    const taskId = String(task.taskId ?? '');
    const record = await request({
      http,
      method: 'POST',
      path: '/sunshine/h5/studentHome/getRunningRecord',
      token,
      body: { taskId, period: 3, pageNum: 1, pageSize: 200 },
    });
    if (record.code === 990002) throw new SunrunError(SUNRUN_RELOGIN_HINT, 'expired');
    if (record.code !== 200) {
      throw new SunrunError(`跑步记录查询失败：${record.message ?? record.code}`, 'record');
    }

    const data = (record.data ?? {}) as {
      overview?: { totalDistance?: string };
      recordList?: { recordItems?: { date?: string; distance?: string }[] }[];
    };
    const runs: SunrunRun[] = [];
    for (const month of data.recordList ?? []) {
      for (const item of month.recordItems ?? []) {
        const km = Number(item.distance);
        if (!Number.isFinite(km) || km <= 0) continue;
        runs.push({ distanceKm: km, ...(item.date ? { date: item.date } : {}) });
      }
    }

    saveCache({ token, expiresAt: tokenExpiry(token), taskId });

    return {
      taskId,
      ...(typeof task.taskName === 'string' ? { taskName: task.taskName } : {}),
      ...(typeof task.startDate === 'string' ? { startDate: task.startDate } : {}),
      ...(typeof task.endDate === 'string' ? { endDate: task.endDate } : {}),
      runs,
      totalDistanceKm: Number(data.overview?.totalDistance ?? 0) || runs.reduce((s, r) => s + r.distanceKm, 0),
      fetchedAt: new Date().toISOString(),
    };
  });
}
