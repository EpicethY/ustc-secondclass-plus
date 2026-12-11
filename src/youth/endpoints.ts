/**
 * 青春科大（young.ustc.edu.cn，智慧团学平台）后端接口清单。
 *
 * 全部挂在 `https://young.ustc.edu.cn/login/wisdom-group-learning-bg` 之下，
 * 请求头需要带 `X-Access-Token`（由登录接口返回）。
 * 路径与状态码来自平台前端 bundle 与实测响应。
 */

export const API_PREFIX = '/login/wisdom-group-learning-bg';

export const ENDPOINTS = {
  /** CAS 换票（GET + query：ticket、service） */
  checkSsoLogin: '/cas/client/checkSsoLogin',
  /** 平台自有登录（jeecg 风格，学生账号一般走 CAS） */
  login: '/sys/login',
  logout: '/sys/logout',

  /** 五育模块学时 + 星级（本学年已生效）：{ sumScore, hours{d,z,t,m,l}, score, activity } */
  moduleScoreAndHours: '/score/scScoreReport/getModuleScoreAndHours',
  /** 逐学年逐模块学时明细：[{ xnMap:{xn,sumHours}, itemMap{d:[{itemName,hours}],…} }] */
  userScoreHours: '/score/scScoreReport/userScoreHours',
  /** 学生信息（部分账号 404，优先用登录返回的 userInfo） */
  scoreReportProfile: '/score/scScoreReport/queryByUserId',

  /** 我的报名记录（分页，需 userId）：[{ itemId, itemHours, registrationTime, … }] */
  myRegistrations: '/item/scItemRegistration/list',
  /** 项目详情（含 itemStatus、module、et、validHour） */
  itemById: '/item/scItem/queryById',
  /** 学时公示名单（可按 userCode 过滤）：确认本人是否在公示列表中 */
  publicityHours: '/item/summary/listHours',

  /** 字典：五育模块 */
  dictItemModule: '/sys/dict/getDictItems/item_module',
  /** 字典：项目状态（26 报名中 … 30 学时公示中、31 追加学时公示 …） */
  dictItemStatus: '/sys/dict/getDictItems/statistics_item_status',
  /** 字典：学时申诉类型（add_hours 追加学时 / cancel_hours 学时取消） */
  dictAppealType: '/sys/dict/getDictItems/appeal_type',
} as const;

/** 平台项目状态字典（statistics_item_status）。 */
export const ITEM_STATUS_TEXT: Record<number, string> = {
  [-4]: '不同意举办',
  [-3]: '异常结项',
  [-1]: '驳回',
  1: '申请中',
  6: '立项',
  8: '补充信息',
  10: '发布',
  26: '报名中',
  28: '报名已结束',
  30: '学时公示中',
  31: '追加学时公示',
  32: '公示已结束',
  33: '学时申请中',
  34: '学时审核通过',
  35: '学时驳回',
  40: '结项',
};

/** 学时已计入官方学时（平台上已发放）。34 学时审核通过也已经在平台数字里。 */
export const ITEM_STATUS_EFFECTIVE = new Set([32, 34, 40]);

/** 公示中 / 追加学时公示：学时在途，显示为 (+x)。 */
export const ITEM_STATUS_PENDING = new Set([30, 31]);

/**
 * 学时申请中：项目已结束、学时还在走申请流程。
 * 平台这个阶段**没有**学时公示名单，也还没计入已发学时，所以要按项目有效学时补进在途。
 */
export const ITEM_STATUS_APPLYING = new Set([33]);

/** 已报名、项目尚未结束：显示为「已报名但未结束」。 */
export const ITEM_STATUS_ENROLLED_OPEN = new Set([26, 28]);

/** 项目已结束（含异常），不再产生新学时。 */
export const ITEM_STATUS_FINISHED = new Set([-3, 32, 34, 35, 40]);

export type ItemStatusCategory = 'pending' | 'applying' | 'enrolled-open' | 'effective' | 'finished' | 'unknown';

/** 把平台状态码归类。 */
export function categorizeItemStatus(status: number | string | null | undefined): ItemStatusCategory {
  const code = typeof status === 'string' ? Number(status) : status;
  if (code === undefined || code === null || Number.isNaN(code)) return 'unknown';
  if (ITEM_STATUS_PENDING.has(code)) return 'pending';
  if (ITEM_STATUS_APPLYING.has(code)) return 'applying';
  if (ITEM_STATUS_ENROLLED_OPEN.has(code)) return 'enrolled-open';
  if (ITEM_STATUS_EFFECTIVE.has(code)) return 'effective';
  if (ITEM_STATUS_FINISHED.has(code)) return 'finished';
  return 'unknown';
}

export function itemStatusText(status: number | string | null | undefined): string {
  const code = typeof status === 'string' ? Number(status) : status;
  if (code === undefined || code === null) return '';
  return ITEM_STATUS_TEXT[code] ?? String(code);
}

/** 兼容旧名：作品/申报审核状态文案。 */
export const STATUS_TEXT: Record<string, string> = {
  '-2': '暂存',
  '-1': '驳回',
  '0': '未申请',
  '1': '待评议',
  '2': '待审核',
  '3': '已通过',
  '4': '驳回',
  '5': '已公示',
  '9': '驳回',
};

export function statusText(code: string | number | undefined): string {
  if (code === undefined || code === null) return '';
  return STATUS_TEXT[String(code)] ?? String(code);
}

/** 平台用英文模块键（d/z/t/m/l）。 */
export const MODULE_KEYS = ['d', 'z', 't', 'm', 'l'] as const;
export type PlatformModuleKey = (typeof MODULE_KEYS)[number];

export const MODULE_NAMES: Record<PlatformModuleKey, string> = {
  d: '德',
  z: '智',
  t: '体',
  m: '美',
  l: '劳',
};
