/**
 * SecondClass+ 的领域模型：把平台零散的接口数据，整理成「一眼看清」的学时视图。
 *
 * 设计要点：
 * 1. 平台只显示已生效学时，本项目额外补上三类「还没进账」的学时：
 *    - 学时公示中（项目结项后进入公示期）
 *    - 追加学时公示（申诉/追加认定）
 *    - 已报名但项目尚未结束（预计学时）
 * 2. 所有计算都是纯函数，便于单测与在其他项目里复用。
 */

export type ModuleCode = 'd' | 'z' | 't' | 'm' | 'l';

export const MODULES: readonly { code: ModuleCode; name: string }[] = [
  { code: 'd', name: '德' },
  { code: 'z', name: '智' },
  { code: 't', name: '体' },
  { code: 'm', name: '美' },
  { code: 'l', name: '劳' },
];

export type TotalMode = 'active' | 'lifetime';

export interface StudentProfile {
  username?: string;
  realname?: string;
  college?: string;
  grade?: string;
}

/** 一条「待生效」学时记录（公示中 / 追加公示 / 审核中）。 */
export interface PendingHourItem {
  title: string;
  module: ModuleCode;
  hours: number;
  /** 平台状态文案，如「已公示」「待审核」 */
  status: string;
  /** 归属：项目结项公示、追加学时公示、学时申报审核 */
  source: 'project-publicity' | 'extra-publicity' | 'credit-apply' | 'unknown';
  /** 是否已在学校公示名单里核实到本人（true 才计入） */
  verifiedByPublicityList?: boolean;
}

/** 一条「已报名但未结束」的项目。 */
export interface EnrolledOpenItem {
  title: string;
  module: ModuleCode;
  /** 预计可获得学时 */
  hours: number;
  /** 项目结束时间（ISO 或平台原样字符串） */
  endTime?: string;
  status?: string;
}

/** 来自平台之外的补充数据（如阳光跑折算），单独展示，不并入「总」。 */
export interface ModuleExtra {
  /** 数据来源标识，如 sunrun */
  kind: string;
  /** 展示用短文本，如 `阳光跑折算 3学时+1.25km` */
  text: string;
  /** 折算出的学时（仅供参考，不计入 total） */
  hours: number;
  /** 明细，便于调用方自己渲染 */
  detail?: Record<string, number | string>;
}

export interface ModuleSummary {
  code: ModuleCode;
  name: string;
  /** 本学年已生效学时 */
  approvedThisYear: number;
  /** 公示中 / 追加公示，待生效学时（显示为 +x） */
  pending: number;
  /** 已报名但未结束项目的预计学时 */
  enrolledOpen: number;
  /** 历史累计已生效学时（含往年） */
  approvedAllYears: number;
  /** 按口径计算的总学时 */
  total: number;
  pendingItems: PendingHourItem[];
  enrolledItems: EnrolledOpenItem[];
  /** 平台之外的补充来源（如阳光跑折算），不参与 total 计算 */
  extras?: ModuleExtra[];
}

export interface CreditSummary {
  student: StudentProfile;
  /** 学年标签，如 2026-2027 */
  academicYear: string;
  generatedAt: string;
  modules: ModuleSummary[];
  totals: {
    approvedThisYear: number;
    pending: number;
    enrolledOpen: number;
    approvedAllYears: number;
    total: number;
  };
  /** 计算过程中发现的数据缺口，便于调用方判断可信度 */
  warnings: string[];
}

/** 平台返回的模块学时表，键为 d/z/t/m/l。 */
export type PlatformModuleHours = Partial<Record<ModuleCode, number | string | null | undefined>>;

/** 统一成一位小数，避免浮点误差污染展示。 */
export function roundHours(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

export function toHours(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export interface BuildSummaryInput {
  student: StudentProfile;
  academicYear: string;
  /** 本学年各模块已生效学时 */
  approvedThisYear: PlatformModuleHours;
  /** 各模块历史累计已生效学时（可选） */
  approvedAllYears?: PlatformModuleHours;
  pendingItems?: PendingHourItem[];
  enrolledItems?: EnrolledOpenItem[];
  /** 平台之外的补充来源，按模块归置（如体模块的阳光跑折算） */
  extras?: Partial<Record<ModuleCode, ModuleExtra[]>>;
  totalMode?: TotalMode;
  warnings?: string[];
  now?: Date;
}

/** 组装最终视图（纯函数）。 */
export function buildSummary(input: BuildSummaryInput): CreditSummary {
  const totalMode = input.totalMode ?? 'lifetime';
  const pendingItems = input.pendingItems ?? [];
  const enrolledItems = input.enrolledItems ?? [];
  const warnings = [...(input.warnings ?? [])];

  const modules = MODULES.map(({ code, name }) => {
    const approvedThisYear = roundHours(toHours(input.approvedThisYear[code]));
    const approvedAllYears = roundHours(toHours(input.approvedAllYears?.[code] ?? approvedThisYear));
    const ownPending = pendingItems.filter((i) => i.module === code);
    const ownEnrolled = enrolledItems.filter((i) => i.module === code);
    const pending = roundHours(ownPending.reduce((s, i) => s + i.hours, 0));
    const enrolledOpen = roundHours(ownEnrolled.reduce((s, i) => s + i.hours, 0));
    // 「总」= 从第一学年到当前学年已发放 + 在途（公示中 / 学时申请中）；不含「已报名但未结束」
    const base = totalMode === 'active' ? approvedThisYear : approvedAllYears;
    const extras = input.extras?.[code];
    return {
      code,
      name,
      approvedThisYear,
      pending,
      enrolledOpen,
      approvedAllYears,
      total: roundHours(base + pending),
      pendingItems: ownPending,
      enrolledItems: ownEnrolled,
      ...(extras && extras.length > 0 ? { extras } : {}),
    } satisfies ModuleSummary;
  });

  const others = pendingItems.filter((i) => !MODULES.some((m) => m.code === i.module));
  const othersEnrolled = enrolledItems.filter((i) => !MODULES.some((m) => m.code === i.module));
  if (others.length > 0 || othersEnrolled.length > 0) {
    warnings.push(
      `${others.length + othersEnrolled.length} 条记录的模块无法识别，未计入五育统计。`,
    );
  }

  const sum = (pick: (m: ModuleSummary) => number) => roundHours(modules.reduce((s, m) => s + pick(m), 0));

  return {
    student: input.student,
    academicYear: input.academicYear,
    generatedAt: (input.now ?? new Date()).toISOString(),
    modules,
    totals: {
      approvedThisYear: sum((m) => m.approvedThisYear),
      pending: sum((m) => m.pending),
      enrolledOpen: sum((m) => m.enrolledOpen),
      approvedAllYears: sum((m) => m.approvedAllYears),
      total: sum((m) => m.total),
    },
    warnings,
  };
}

const fmt = (n: number): string => {
  const r = roundHours(n);
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
};

/**
 * 单模块展示行，形如：
 * `德：本学年 10（+3）| 已报名但未结束 2 | 总 13`
 *
 * 「总」= 从第一学年到当前学年已发放 + 在途（公示中 / 学时申请中，不含已报名但未结束），
 * 所以这里不再在总后面重复 `（+x）`——公示部分已经含在里面了。
 */
export function formatModuleLine(module: ModuleSummary): string {
  const pending = module.pending > 0 ? `（+${fmt(module.pending)}）` : '（+0）';
  const extras = (module.extras ?? []).map((e) => ` | ${e.text}`).join('');
  return `${module.name}：本学年 ${fmt(module.approvedThisYear)}${pending}| 已报名但未结束 ${fmt(
    module.enrolledOpen,
  )} | 总 ${fmt(module.total)}${extras}`;
}

/**
 * 总数行：`总学时：58.5（+11.5）（已发放 58.5，本学年 58.5）`。
 * 前面的数字只放「已发放」，在途学时放进括号，和分模块行的 `本学年 61（+9）` 一致。
 */
export function formatTotalLine(summary: CreditSummary): string {
  const { totals } = summary;
  // total = 基底 + 在途，所以基底直接由 total 反推，兼容 lifetime / active 两种口径
  const base = roundHours(totals.total - totals.pending);
  const pending = totals.pending > 0 ? `（+${fmt(totals.pending)}）` : '';
  return `总学时：${fmt(base)}${pending}（已发放 ${fmt(
    totals.approvedAllYears,
  )}，本学年 ${fmt(totals.approvedThisYear)}）`;
}

/** 整块文本，可直接贴到状态栏 / 聊天窗口 / 小程序卡片。 */
export function formatSummaryText(summary: CreditSummary): string {
  return [...summary.modules.map(formatModuleLine), formatTotalLine(summary)].join('\n');
}

/** 单行紧凑格式，适合窄屏或状态栏。 */
export function formatSummaryCompact(summary: CreditSummary): string {
  const parts = summary.modules.map(
    (m) => `${m.name}${fmt(m.approvedThisYear)}${m.pending > 0 ? `(+${fmt(m.pending)})` : ''}`,
  );
  return `${parts.join(' ')} 总${fmt(summary.totals.total)}${
    summary.totals.pending > 0 ? `(含公示${fmt(summary.totals.pending)})` : ''
  }`;
}
