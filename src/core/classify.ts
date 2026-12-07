/**
 * 纯逻辑：平台数据 → 归类结果。
 *
 * 这里刻意不引入任何 Node 内置模块，浏览器（WebView 注入脚本）与
 * 服务端（HTTP/CLI）共用同一份实现，保证两边算出来的学时完全一致。
 */
import { roundHours, toHours, type ModuleCode } from '../model/credits.ts';
import { categorizeItemStatus, itemStatusText, type ItemStatusCategory } from '../youth/endpoints.ts';

export interface RegistrationRow {
  id?: string;
  itemId: string;
  itemHours?: number | string | null;
  validHour?: number | string | null;
  registrationTime?: number | string | null;
  status?: string | number | null;
  [key: string]: unknown;
}

export interface ItemDetail {
  id?: string;
  itemName?: string;
  module?: string;
  moduleName?: string;
  itemStatus?: number | string;
  examineStatus?: number | string;
  et?: string;
  validHour?: number | string | null;
  serviceHour?: string | number | null;
  itemCategory?: string;
  [key: string]: unknown;
}

/** 公示名单的一行（只列用到的字段）。 */
export interface PublicityRow {
  userCode?: string;
  userId?: string;
  hours?: number | string | null;
  customHours?: number | string | null;
  given?: number | string | null;
}

const MODULE_CODES: readonly ModuleCode[] = ['d', 'z', 't', 'm', 'l'];

/** 平台模块键归一化（兼容「德」等中文字面量）。 */
export function normalizeModuleKey(raw: string | undefined | null): ModuleCode | undefined {
  if (!raw) return undefined;
  const key = raw.trim().toLowerCase();
  if ((MODULE_CODES as readonly string[]).includes(key)) return key as ModuleCode;
  const chinese: Record<string, ModuleCode> = { 德: 'd', 智: 'z', 体: 't', 美: 'm', 劳: 'l' };
  return chinese[raw.trim()];
}

/** 平台返回的是北京时间墙钟，没带时区时必须按 +08:00 解释（否则在 UTC 机器上会偏移 8 小时）。 */
function toPlatformInstant(raw: string): Date | undefined {
  const s = raw.trim().replace(' ', 'T');
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return undefined;

  // 已经带了时区（Z 或 ±hh:mm / ±hhmm）就原样解析
  const hasZone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(s);
  const iso = hasZone
    ? s
    : /^\d{4}-\d{2}-\d{2}$/.test(s)
      ? `${s}T00:00:00+08:00`
      : `${s}+08:00`;

  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** 解析平台的 `2026-12-06 12:00:00`（北京时间）/ 秒或毫秒时间戳。 */
export function parsePlatformTime(value: unknown): Date | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  if (typeof value === 'number') {
    // 10 位是秒，13 位是毫秒
    const ms = Math.abs(value) < 1e12 ? value * 1000 : value;
    return new Date(ms);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{10,13}$/.test(trimmed)) {
      const ms = trimmed.length === 10 ? Number(trimmed) * 1000 : Number(trimmed);
      return new Date(ms);
    }
    return toPlatformInstant(trimmed);
  }
  return undefined;
}

/** 依据北京时间推断学年（9 月 1 日切换）。 */
export function inferAcademicYear(now = new Date(), timeZone = 'Asia/Shanghai'): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  const startYear = month >= 9 ? year : year - 1;
  return `${startYear}-${startYear + 1}`;
}

/** 判断学年记录是否属于目标学年（容忍「2026-2027 学年」「2026」等写法）。 */
export function matchesAcademicYear(label: string | undefined, academicYear: string): boolean {
  if (!label) return false;
  const normalized = label
    .replace(/\s/g, '')
    .replace(/[—–~至]/g, '-')
    .replace(/学年|年度|年/g, '');
  if (normalized === academicYear) return true;
  const start = academicYear.split('-')[0] ?? '';
  return start !== '' && normalized === start;
}

/** 把一条报名 + 项目详情归类成展示所需的数据。 */
export function classifyRegistration(
  registration: RegistrationRow,
  detail: ItemDetail | undefined,
  _now: Date,
): {
  category: ItemStatusCategory;
  module?: ModuleCode;
  hours: number;
  title: string;
  statusText: string;
  endTime?: string;
} {
  const status = detail?.itemStatus ?? detail?.examineStatus;
  const category = categorizeItemStatus(status);
  const module = normalizeModuleKey(detail?.module ?? detail?.moduleName);
  const hours = roundHours(toHours(detail?.validHour ?? registration.validHour ?? registration.itemHours));
  const endAt = parsePlatformTime(detail?.et);
  return {
    category,
    ...(module ? { module } : {}),
    hours,
    title: detail?.itemName ?? registration.itemId,
    statusText: itemStatusText(status),
    ...(endAt ? { endTime: endAt.toISOString() } : {}),
  };
}

/**
 * 在公示名单里找本人：命中则用名单学时（hours 优先，其次 customHours）。
 * 返回 undefined 表示名单不可用，调用方应退化为估算。
 */
export function resolvePublicityRow(
  rows: readonly PublicityRow[],
  userCode: string,
): { inList: boolean; hours?: number } | undefined {
  if (rows.length === 0) return { inList: false };
  const mine = rows.filter((r) => {
    const code = r.userCode ?? r.userId;
    return code === undefined || code === userCode;
  });
  if (mine.length === 0) return { inList: false };
  const hours = roundHours(toHours(mine[0]?.hours ?? mine[0]?.customHours));
  return { inList: true, ...(hours > 0 ? { hours } : {}) };
}

/**
 * 从 JWT 载荷里取学号与过期时间（平台 token 就是 JWT，载荷含 username/exp）。
 * 不是 JWT 或解析失败时返回 undefined。
 */
export function parseTokenClaims(token: string): { username?: string; exp?: number } | undefined {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return undefined;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes)) as { username?: string; exp?: number };
    return {
      ...(typeof claims.username === 'string' ? { username: claims.username } : {}),
      ...(typeof claims.exp === 'number' ? { exp: claims.exp } : {}),
    };
  } catch {
    return undefined;
  }
}
