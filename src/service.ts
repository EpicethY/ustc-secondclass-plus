/**
 * 业务服务层：登录 → 抓取 → 归类 → 计算 → 缓存。
 *
 * 数据来源（均已用真实账号验证）：
 *   本学年已生效   /score/scScoreReport/getModuleScoreAndHours → hours{d,z,t,m,l}
 *   历年明细       /score/scScoreReport/userScoreHours → [{ xnMap:{xn,sumHours}, itemMap }]
 *   我的报名       /item/scItemRegistration/list?userId=… → [{ itemId, itemHours, … }]
 *   项目状态       /item/scItem/queryById?id=… → itemStatus / module / et / validHour
 *
 * 平台页面只展示「已生效」的部分，所以这里额外把两类「在途」数据算出来：
 *   · itemStatus 30（学时公示中）、31（追加学时公示） → pending（显示 (+x)）
 *   · itemStatus 26（报名中）、28（报名已结束）且项目未结束 → 已报名但未结束
 */
import type { Config } from './config.ts';
import type { Logger } from './logger.ts';
import { SessionManager } from './auth/index.ts';
import { AuthExpiredError, YouthApiError, YouthClient } from './youth/client.ts';
import { categorizeItemStatus, ENDPOINTS, itemStatusText, type ItemStatusCategory } from './youth/endpoints.ts';
import {
  buildSummary,
  roundHours,
  toHours,
  type CreditSummary,
  type EnrolledOpenItem,
  type ModuleCode,
  type PendingHourItem,
  type PlatformModuleHours,
  type StudentProfile,
} from './model/credits.ts';

const MODULE_CODES: readonly ModuleCode[] = ['d', 'z', 't', 'm', 'l'];

/** 公示名单的一行（只列用到的字段）。 */
export interface PublicityRow {
  userCode?: string;
  userId?: string;
  hours?: number | string | null;
  customHours?: number | string | null;
  given?: number | string | null;
}

/**
 * 在公示名单里找本人（纯函数）。
 *
 * 平台允许按 userCode 过滤，但服务端实现不保证一定过滤，所以这里再兜一次：
 * 命中则用名单上的学时（hours 优先，其次 customHours）。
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

const DETAIL_CACHE_TTL_MS = 30 * 60 * 1000;
const DETAIL_CONCURRENCY = 6;

export interface CreditServiceOptions {
  config: Config;
  log?: Logger;
  session?: SessionManager;
  /** 覆盖结果缓存时长 */
  cacheTtlMs?: number;
}

/** /score/scScoreReport/getModuleScoreAndHours 的返回。 */
export interface ModuleScorePayload {
  sumScore?: number | string;
  hours?: PlatformModuleHours;
  score?: PlatformModuleHours;
  activity?: Partial<Record<ModuleCode, string>>;
  [key: string]: unknown;
}

/** /score/scScoreReport/userScoreHours 的元素。 */
export interface YearHoursPayload {
  xnMap?: { xn?: string; sumHours?: number | string };
  itemMap?: Partial<Record<ModuleCode, { itemName?: string; hours?: number | string }[]>>;
  moduleMap?: Partial<Record<ModuleCode, unknown>>;
  [key: string]: unknown;
}

/** /item/scItemRegistration/list 的行。 */
export interface RegistrationRow {
  id?: string;
  itemId: string;
  itemHours?: number | string | null;
  validHour?: number | string | null;
  registrationTime?: number | string | null;
  status?: string | number | null;
  [key: string]: unknown;
}

/** /item/scItem/queryById 的返回（只列用到的字段）。 */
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

/** 依据北京时间推断学年（9 月 1 日切换），与服务器时区无关。 */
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

/** 判断某条学年记录是否属于目标学年（容忍「2026-2027 学年」「2026」等写法）。 */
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

function normalizeModuleKey(raw: string | undefined | null): ModuleCode | undefined {
  if (!raw) return undefined;
  const key = raw.trim().toLowerCase();
  if ((MODULE_CODES as readonly string[]).includes(key)) return key as ModuleCode;
  const chinese: Record<string, ModuleCode> = { 德: 'd', 智: 'z', 体: 't', 美: 'm', 劳: 'l' };
  return chinese[raw.trim()];
}

/** 解析平台的 `2026-12-06 12:00:00` / 毫秒时间戳。 */
export function parsePlatformTime(value: unknown): Date | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  if (typeof value === 'number') return new Date(value);
  if (typeof value === 'string') {
    if (/^\d{10,13}$/.test(value)) return new Date(Number(value));
    const normalized = value.includes('T') ? value : value.replace(' ', 'T');
    const d = new Date(normalized);
    return Number.isNaN(d.getTime()) ? undefined : d;
  }
  return undefined;
}

/**
 * 把一条报名 + 项目详情归类成展示所需的数据（纯函数，便于单测）。
 */
export function classifyRegistration(
  registration: RegistrationRow,
  detail: ItemDetail | undefined,
  now: Date,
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

export class CreditService {
  readonly session: SessionManager;
  private readonly config: Config;
  private readonly log?: Logger;
  private readonly ttl: number;
  private client?: YouthClient;
  private cache?: { at: number; value: CreditSummary };
  private identity?: Record<string, unknown>;
  private readonly detailCache = new Map<string, { at: number; value: ItemDetail | undefined }>();
  private readonly publicityCache = new Map<
    string,
    { at: number; value: { inList: boolean; hours?: number } | undefined }
  >();

  constructor(options: CreditServiceOptions) {
    this.config = options.config;
    this.log = options.log;
    this.ttl = options.cacheTtlMs ?? options.config.cacheTtlMs;
    this.session =
      options.session ??
      new SessionManager({ config: options.config, ...(options.log ? { log: options.log } : {}) });
  }

  /** 取得（或复用）带 token 的客户端。 */
  async getClient(forceRefresh = false): Promise<YouthClient> {
    if (forceRefresh) {
      this.client = undefined;
      this.session.invalidate();
    }
    if (this.client) return this.client;
    const session = await this.session.get();
    this.client = new YouthClient({
      baseUrl: this.config.baseUrl,
      token: session.token,
      http: this.session.httpClient,
      ...(this.log ? { log: this.log } : {}),
    });
    return this.client;
  }

  async getSummary(options: { refresh?: boolean } = {}): Promise<CreditSummary> {
    if (!options.refresh && this.cache && Date.now() - this.cache.at < this.ttl) {
      return this.cache.value;
    }
    const value = await this.fetchSummary();
    this.cache = { at: Date.now(), value };
    return value;
  }

  private async fetchSummary(): Promise<CreditSummary> {
    try {
      return await this.collect();
    } catch (error) {
      if (error instanceof AuthExpiredError) {
        this.log?.warn('token 已失效，重新登录');
        this.cache = undefined;
        this.client = undefined;
        await this.getClient(true);
        return this.collect();
      }
      throw error;
    }
  }

  private async collect(): Promise<CreditSummary> {
    const client = await this.getClient();
    const warnings: string[] = [];
    const academicYear = this.config.academicYear ?? inferAcademicYear();
    const now = new Date();

    this.identity = await this.session.userInfo();
    const profile = this.buildProfile();
    const modulePayload = await this.fetchModuleHours(client, warnings);
    const years = await this.fetchYearHours(client, warnings);

    const approvedThisYear = this.pickThisYearHours(modulePayload, years, academicYear);
    const approvedAllYears = this.pickAllYearsHours(modulePayload, years);

    const { pendingItems, enrolledItems } = await this.fetchParticipation(client, warnings, now);

    return buildSummary({
      student: profile,
      academicYear,
      approvedThisYear,
      approvedAllYears,
      pendingItems,
      enrolledItems,
      totalMode: this.config.totalMode,
      warnings,
      now,
    });
  }

  /** 学生信息来自登录返回的 userInfo（平台没有对外的 /user/info）。 */
  private buildProfile(): StudentProfile {
    const info = this.identity ?? {};
    const username = (info.username ?? this.config.auth.username) as string | undefined;
    const realname = info.realname as string | undefined;
    const college = (info.deptName ?? info.college ?? info.collegeName) as string | undefined;
    return {
      ...(typeof username === 'string' ? { username } : {}),
      ...(typeof realname === 'string' ? { realname } : {}),
      ...(typeof college === 'string' ? { college } : {}),
    };
  }

  private sessionUser(): Record<string, unknown> {
    return this.identity ?? {};
  }

  private async fetchModuleHours(client: YouthClient, warnings: string[]): Promise<ModuleScorePayload> {
    try {
      return await client.get<ModuleScorePayload>(ENDPOINTS.moduleScoreAndHours, {
        userId: this.userId(),
      });
    } catch (error) {
      warnings.push(`获取模块学时失败：${(error as Error).message}`);
      return {};
    }
  }

  private async fetchYearHours(client: YouthClient, warnings: string[]): Promise<YearHoursPayload[]> {
    try {
      const result = await client.get<YearHoursPayload[] | { records?: YearHoursPayload[] }>(
        ENDPOINTS.userScoreHours,
        { userId: this.userId() },
      );
      return Array.isArray(result) ? result : (result.records ?? []);
    } catch (error) {
      warnings.push(`获取逐学年学时失败：${(error as Error).message}`);
      return [];
    }
  }

  private userId(): string | undefined {
    const info = this.sessionUser();
    const id = info.id ?? info.username;
    return typeof id === 'string' ? id : undefined;
  }

  private pickThisYearHours(
    modulePayload: ModuleScorePayload,
    years: YearHoursPayload[],
    academicYear: string,
  ): PlatformModuleHours {
    // 平台 getModuleScoreAndHours 返回的就是本学年口径，直接采用
    if (modulePayload.hours && Object.values(modulePayload.hours).some((v) => toHours(v) > 0)) {
      return modulePayload.hours;
    }
    // 兜底：从学年明细里挑目标学年
    const matched = years.find((y) => matchesAcademicYear(y.xnMap?.xn, academicYear));
    if (matched?.itemMap) {
      const out: PlatformModuleHours = {};
      for (const code of MODULE_CODES) {
        const items = matched.itemMap[code];
        if (Array.isArray(items)) out[code] = items.reduce((s, i) => s + toHours(i.hours), 0);
      }
      return out;
    }
    return modulePayload.hours ?? {};
  }

  private pickAllYearsHours(
    modulePayload: ModuleScorePayload,
    years: YearHoursPayload[],
  ): PlatformModuleHours {
    if (years.length === 0) return modulePayload.hours ?? {};
    const out: PlatformModuleHours = {};
    for (const code of MODULE_CODES) {
      out[code] = years.reduce((sum, y) => {
        const items = y.itemMap?.[code] ?? [];
        return sum + items.reduce((s, i) => s + toHours(i.hours), 0);
      }, 0);
    }
    return out;
  }

  /** 拉取我的报名，并逐个补齐项目状态。 */
  private async fetchRegistrations(client: YouthClient, warnings: string[]): Promise<RegistrationRow[]> {
    const userId = this.userId();
    if (!userId) {
      warnings.push('未能确定学号，无法读取报名记录');
      return [];
    }
    try {
      const result = await client.get<{ records?: RegistrationRow[] } | RegistrationRow[]>(
        ENDPOINTS.myRegistrations,
        { userId, pageNo: 1, pageSize: 200 },
      );
      return Array.isArray(result) ? result : (result.records ?? []);
    } catch (error) {
      warnings.push(`获取报名记录失败：${(error as Error).message}`);
      return [];
    }
  }

  /** 项目详情带 30 分钟内存缓存，避免每次刷新都打 30+ 次请求。 */
  private async fetchItemDetail(client: YouthClient, itemId: string): Promise<ItemDetail | undefined> {
    const hit = this.detailCache.get(itemId);
    if (hit && Date.now() - hit.at < DETAIL_CACHE_TTL_MS) return hit.value;
    let value: ItemDetail | undefined;
    try {
      value = await client.get<ItemDetail>(ENDPOINTS.itemById, { id: itemId });
    } catch {
      value = undefined;
    }
    this.detailCache.set(itemId, { at: Date.now(), value });
    return value;
  }

  private async fetchDetails(client: YouthClient, ids: string[]): Promise<Map<string, ItemDetail>> {
    const out = new Map<string, ItemDetail>();
    let cursor = 0;
    const worker = async () => {
      while (cursor < ids.length) {
        const id = ids[cursor++];
        if (!id) continue;
        const detail = await this.fetchItemDetail(client, id);
        if (detail) out.set(id, detail);
      }
    };
    await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, ids.length || 1) }, worker));
    return out;
  }

  /** 归类出「公示中」与「已报名但未结束」。 */
  private async fetchParticipation(
    client: YouthClient,
    warnings: string[],
    now: Date,
  ): Promise<{ pendingItems: PendingHourItem[]; enrolledItems: EnrolledOpenItem[] }> {
    const registrations = await this.fetchRegistrations(client, warnings);
    if (registrations.length === 0) return { pendingItems: [], enrolledItems: [] };

    const ids = [...new Set(registrations.map((r) => r.itemId).filter(Boolean))];
    const details = await this.fetchDetails(client, ids);

    const missing = ids.filter((id) => !details.has(id)).length;
    if (missing > 0) {
      warnings.push(`${missing} 个项目的状态未能读取，相关学时可能未计入`);
    }

    const pendingItems: PendingHourItem[] = [];
    const enrolledItems: EnrolledOpenItem[] = [];
    const excluded: string[] = [];
    let publicityDisabledNoted = false;

    for (const reg of registrations) {
      const detail = details.get(reg.itemId);
      const info = classifyRegistration(reg, detail, now);
      if (!info.module) continue;
      if (info.category === 'pending') {
        // 关键校验：项目处于「学时公示」不等于我一定在公示名单里
        // （未签到、作品未过审、被剔除的人不会出现在名单中）
        // 可用 VERIFY_PUBLICITY=0 关闭该核对，改为按项目有效学时估算。
        if (!this.config.verifyPublicity) {
          if (!publicityDisabledNoted) {
            warnings.push('已按 VERIFY_PUBLICITY=0 关闭公示名单核对，公示学时按项目有效学时估算');
            publicityDisabledNoted = true;
          }
          pendingItems.push({
            title: info.title,
            module: info.module,
            hours: info.hours,
            status: info.statusText,
            source: info.statusText.includes('追加') ? 'extra-publicity' : 'project-publicity',
            verifiedByPublicityList: false,
          });
          continue;
        }
        const verified = await this.lookupPublicity(client, reg.itemId);
        if (verified && verified.inList === false) {
          excluded.push(info.title);
          continue;
        }
        const hours = verified?.hours ?? info.hours;
        pendingItems.push({
          title: info.title,
          module: info.module,
          hours,
          status: info.statusText,
          source: info.statusText.includes('追加') ? 'extra-publicity' : 'project-publicity',
          verifiedByPublicityList: verified?.inList ?? false,
        });
      } else if (info.category === 'enrolled-open') {
        const endAt = parsePlatformTime(detail?.et);
        // 项目已过结束时间就算结束，不再计入「未结束」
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
        `${excluded.length} 个「学时公示中」项目里没有你的公示记录，已不计入：${excluded
          .slice(0, 3)
          .join('、')}${excluded.length > 3 ? ' 等' : ''}`,
      );
    }
    return { pendingItems, enrolledItems };
  }

  /**
   * 查项目公示名单里有没有本人。
   *
   * `GET /item/summary/listHours?itemId=…&userCode=…` 支持按学号过滤，
   * 所以每个项目只要 1 次请求，不必翻页。结果缓存 30 分钟。
   */
  private async lookupPublicity(
    client: YouthClient,
    itemId: string,
  ): Promise<{ inList: boolean; hours?: number } | undefined> {
    const cached = this.publicityCache.get(itemId);
    if (cached && Date.now() - cached.at < DETAIL_CACHE_TTL_MS) return cached.value;

    const userCode = this.userId();
    if (!userCode) return undefined;
    let value: { inList: boolean; hours?: number } | undefined;
    try {
      const res = await client.get<
        { records?: PublicityRow[] } | PublicityRow[]
      >(ENDPOINTS.publicityHours, { itemId, userCode, pageNo: 1, pageSize: 1 });
      const rows = Array.isArray(res) ? res : (res.records ?? []);
      value = resolvePublicityRow(rows, userCode);
    } catch {
      value = undefined; // 接口不可用时退回按项目学时估算，并保持静默
    }
    this.publicityCache.set(itemId, { at: Date.now(), value });
    return value;
  }

  /** 探针模式：把各接口的原始响应交出来，便于适配平台改版。 */
  async probe(): Promise<Record<string, unknown>> {
    const client = await this.getClient();
    const out: Record<string, unknown> = {};
    const userId = this.userId();
    const calls: [string, () => Promise<unknown>][] = [
      ['moduleScoreAndHours', () => client.get(ENDPOINTS.moduleScoreAndHours, { userId })],
      ['userScoreHours', () => client.get(ENDPOINTS.userScoreHours, { userId })],
      ['myRegistrations', () => client.get(ENDPOINTS.myRegistrations, { userId, pageNo: 1, pageSize: 5 })],
      ['dictItemModule', () => client.get(ENDPOINTS.dictItemModule)],
      ['dictItemStatus', () => client.get(ENDPOINTS.dictItemStatus)],
    ];
    for (const [name, fn] of calls) {
      try {
        out[name] = await fn();
      } catch (error) {
        out[name] = {
          __error: error instanceof YouthApiError ? error.message : String(error),
          __type: error instanceof Error ? error.name : 'Error',
        };
      }
    }
    return out;
  }
}
