/**
 * WebView 注入版采集器（方案 A）。
 *
 * 运行环境：已经登录青春科大的页面（同源），不需要密码、不需要服务器。
 * 身份不是靠读密码，而是从页面 localStorage 里的 JWT token 解出 `username`。
 *
 * 用法（ArkTS / 前端）：
 *   const json = await window.SecondClassPlus.collectJson();   // 返回 JSON 字符串
 *   const result = await window.SecondClassPlus.collect();     // 返回对象
 *
 * 返回结构：
 *   { ok: true,  needLogin: false, ...summary }               —— 成功
 *   { ok: false, needLogin: true,  loginUrl, reason }          —— 未登录/已过期
 *   { ok: false, needLogin: false, reason }                    —— 接口异常
 */
import { buildSummary, formatSummaryText, type CreditSummary, type ModuleCode } from '../model/credits.ts';
import { API_PREFIX, ENDPOINTS } from '../youth/endpoints.ts';
import {
  classifyRegistration,
  inferAcademicYear,
  parsePlatformTime,
  parseTokenClaims,
  resolvePublicityRow,
} from '../core/classify.ts';

type AnyGlobal = Record<string, any>;

const DEFAULT_BASE_URL = 'https://young.ustc.edu.cn';
const LOGIN_PATH = '/login/sc-wisdom-group-learning/';

export interface CollectOptions {
  /** 直接指定 token（不传则从 localStorage 里找） */
  token?: string;
  /** 站点根地址，默认 https://young.ustc.edu.cn */
  baseUrl?: string;
  /** 目标学年，如 2026-2027 */
  academicYear?: string;
  /** 是否核对公示名单，默认 true */
  verifyPublicity?: boolean;
  /** 合计口径：lifetime（默认）或 active */
  totalMode?: 'lifetime' | 'active';
  /** 项目详情并发数，默认 5 */
  concurrency?: number;
}

export type CollectResult =
  | ({
      ok: true;
      needLogin: false;
      loginUrl: string;
      collectedAt: string;
      text: string;
    } & CreditSummary)
  | { ok: false; needLogin: true; loginUrl: string; reason: string }
  | { ok: false; needLogin: false; loginUrl: string; reason: string };

function host(): AnyGlobal {
  const g = globalThis as AnyGlobal;
  return typeof g.window !== 'undefined' && g.window ? g.window : g;
}

function storage(): AnyGlobal | undefined {
  try {
    return host().localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/** 从 localStorage 里挑一个未过期的平台 JWT，并解出学号。 */
export function findTokenFromStorage(): { token: string; username?: string } | undefined {
  const ls = storage();
  if (!ls) return undefined;
  const now = Math.floor(Date.now() / 1000);
  const found: { token: string; username?: string; exp?: number }[] = [];
  try {
    for (let i = 0; i < (ls.length ?? 0); i++) {
      const key = ls.key(i);
      if (!key) continue;
      const value = ls.getItem(key);
      if (typeof value !== 'string' || value.length < 20 || !value.startsWith('eyJ')) continue;
      if (!value.includes('.')) continue;
      const claims = parseTokenClaims(value);
      if (!claims) continue;
      if (claims.exp !== undefined && claims.exp < now) continue;
      found.push({ token: value, ...(claims.username ? { username: claims.username } : {}), ...(claims.exp ? { exp: claims.exp } : {}) });
    }
  } catch {
    return undefined;
  }
  // 优先选能看到学号的
  const best = found.find((f) => f.username) ?? found[0];
  return best ? { token: best.token, ...(best.username ? { username: best.username } : {}) } : undefined;
}

class LoginRequired extends Error {}
class ApiFailure extends Error {}

function makeRequester(baseUrl: string, token: string) {
  return async function request<T>(
    path: string,
    query: Record<string, string | number | boolean | undefined> = {},
  ): Promise<T> {
    const url = new URL(`${baseUrl}${API_PREFIX}${path}`);
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    }
    let res: Response;
    try {
      res = await fetch(url.toString(), {
        headers: { 'X-Access-Token': token, accept: 'application/json' },
        credentials: 'include',
      });
    } catch (error) {
      throw new ApiFailure(`网络请求失败：${(error as Error).message}`);
    }
    const text = await res.text();
    let body: { success?: boolean; message?: string; result?: T };
    try {
      body = JSON.parse(text);
    } catch {
      throw new ApiFailure(`接口返回非 JSON（HTTP ${res.status}）`);
    }
    if (body.success === false) {
      const message = body.message ?? `HTTP ${res.status}`;
      if (/token/i.test(message) || /登录/.test(message) || res.status === 401) {
        throw new LoginRequired(message);
      }
      throw new ApiFailure(message);
    }
    return (body.result ?? (body as unknown)) as T;
  };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(limit, 1), items.length || 1) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      const item = items[index] as T;
      out[index] = await fn(item);
    }
  });
  await Promise.all(workers);
  return out;
}

/** 主采集流程。 */
export async function collect(options: CollectOptions = {}): Promise<CollectResult> {
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const loginUrl = `${baseUrl}${LOGIN_PATH}`;

  const discovered = options.token
    ? { token: options.token, ...(parseTokenClaims(options.token)?.username ? { username: parseTokenClaims(options.token)!.username } : {}) }
    : findTokenFromStorage();

  if (!discovered?.token) {
    return { ok: false, needLogin: true, loginUrl, reason: '页面里没有可用的登录 token' };
  }
  const username = discovered.username;
  if (!username) {
    return { ok: false, needLogin: true, loginUrl, reason: 'token 里没有学号信息（可能不是平台 token）' };
  }

  const request = makeRequester(baseUrl, discovered.token);
  const warnings: string[] = [];
  const academicYear = options.academicYear ?? inferAcademicYear();
  const verifyPublicity = options.verifyPublicity !== false;
  const concurrency = options.concurrency ?? 5;

  try {
    const modulePayload = await request<{
      hours?: Partial<Record<ModuleCode, number | string>>;
      sumScore?: number | string;
      score?: Partial<Record<ModuleCode, number | string>>;
    }>(ENDPOINTS.moduleScoreAndHours, { userId: username });

    const years = await request<
      { xnMap?: { xn?: string }; itemMap?: Partial<Record<ModuleCode, { hours?: number | string }[]>> }[]
    >(ENDPOINTS.userScoreHours, { userId: username }).catch(() => []);

    const registrations = await request<{
      records?: { itemId: string; itemHours?: number | string | null; validHour?: number | string | null }[];
    }>(ENDPOINTS.myRegistrations, { userId: username, pageNo: 1, pageSize: 200 })
      .then((r) => (Array.isArray(r) ? r : (r.records ?? [])))
      .catch((error) => {
        warnings.push(`获取报名记录失败：${(error as Error).message}`);
        return [];
      });

    const itemIds = [...new Set(registrations.map((r) => r.itemId).filter(Boolean))];
    const details = await mapLimit(itemIds, concurrency, async (id) => {
      try {
        return await request<Record<string, unknown>>(ENDPOINTS.itemById, { id });
      } catch {
        return undefined;
      }
    });
    const detailMap = new Map<string, Record<string, unknown>>();
    itemIds.forEach((id, i) => {
      const d = details[i];
      if (d) detailMap.set(id, d);
    });

    const now = new Date();
    const pendingItems: {
      title: string;
      module: ModuleCode;
      hours: number;
      status: string;
      source: 'project-publicity' | 'extra-publicity' | 'credit-apply' | 'unknown';
      verifiedByPublicityList?: boolean;
    }[] = [];
    const enrolledItems: {
      title: string;
      module: ModuleCode;
      hours: number;
      endTime?: string;
      status?: string;
    }[] = [];
    const excluded: string[] = [];

    for (const reg of registrations) {
      const detail = detailMap.get(reg.itemId);
      const info = classifyRegistration(reg, detail as never, now);
      if (!info.module) continue;

      if (info.category === 'pending') {
        let hours = info.hours;
        let verified = false;
        if (verifyPublicity) {
          try {
            const rows = await request<{ records?: unknown[] } | unknown[]>(ENDPOINTS.publicityHours, {
              itemId: reg.itemId,
              userCode: username,
              pageNo: 1,
              pageSize: 1,
            });
            const list = Array.isArray(rows) ? rows : (rows.records ?? []);
            const verdict = resolvePublicityRow(list as never[], username);
            if (verdict && verdict.inList === false) {
              excluded.push(info.title);
              continue;
            }
            if (verdict?.inList) {
              verified = true;
              if (verdict.hours !== undefined) hours = verdict.hours;
            }
          } catch {
            /* 名单读不到就按项目学时估算 */
          }
        }
        pendingItems.push({
          title: info.title,
          module: info.module,
          hours,
          status: info.statusText,
          source: info.statusText.includes('追加') ? 'extra-publicity' : 'project-publicity',
          verifiedByPublicityList: verified,
        });
      } else if (info.category === 'applying') {
        // 学时申请中：平台没有公示名单，也还没计入已发学时，按项目有效学时补进在途
        pendingItems.push({
          title: info.title,
          module: info.module,
          hours: info.hours,
          status: info.statusText,
          source: 'credit-apply',
          verifiedByPublicityList: false,
        });
      } else if (info.category === 'enrolled-open') {
        const endAt = parsePlatformTime((detail as { et?: string } | undefined)?.et);
        if (endAt && endAt.getTime() < now.getTime()) continue;
        enrolledItems.push({
          title: info.title,
          module: info.module,
          hours: info.hours,
          ...(info.endTime ? { endTime: info.endTime } : {}),
          ...(info.statusText ? { status: info.statusText } : {}),
        });
      }
    }

    if (excluded.length > 0) {
      warnings.push(
        `${excluded.length} 个「学时公示中」项目里没有你的公示记录，已不计入：\n` +
          excluded.map((title) => `  - ${title}`).join('\n'),
      );
    }

    const summary = buildSummary({
      student: { username },
      academicYear,
      approvedThisYear: modulePayload.hours ?? {},
      approvedAllYears: years.length
        ? Object.fromEntries(
            (['d', 'z', 't', 'm', 'l'] as ModuleCode[]).map((code) => [
              code,
              years.reduce(
                (sum, y) =>
                  sum +
                  (y.itemMap?.[code] ?? []).reduce(
                    (s, item) => s + Number(item.hours ?? 0),
                    0,
                  ),
                0,
              ),
            ]),
          )
        : modulePayload.hours ?? {},
      pendingItems,
      enrolledItems,
      totalMode: options.totalMode ?? 'lifetime',
      warnings,
      now,
    });

    return {
      ok: true,
      needLogin: false,
      loginUrl,
      collectedAt: new Date().toISOString(),
      text: formatSummaryText(summary),
      ...summary,
    };
  } catch (error) {
    if (error instanceof LoginRequired) {
      return { ok: false, needLogin: true, loginUrl, reason: error.message };
    }
    return {
      ok: false,
      needLogin: false,
      loginUrl,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

/** 返回 JSON 字符串，方便 ArkTS 的 runJavaScriptExt 直接取结果。 */
export async function collectJson(options: CollectOptions = {}): Promise<string> {
  return JSON.stringify(await collect(options));
}

/** 采集完成后回调原生注入的桥：window.NativeBridge.onCollectResult(id, json)。 */
export async function collectWithCallback(callbackId: string, options: CollectOptions = {}): Promise<void> {
  const json = await collectJson(options);
  const bridge = host().NativeBridge as { onCollectResult?: (id: string, json: string) => void } | undefined;
  if (bridge?.onCollectResult) {
    try {
      bridge.onCollectResult(callbackId, json);
    } catch {
      /* 回调失败不影响返回值 */
    }
  }
}

export const version = '0.3.0';

const api = { version, collect, collectJson, collectWithCallback, findTokenFromStorage };
host().SecondClassPlus = api;

export default api;
