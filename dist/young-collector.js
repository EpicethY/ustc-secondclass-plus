/*! SecondClass+ WebView collector v0.3.0
 *  注入已登录的青春科大页面后使用：
 *    await window.SecondClassPlus.collectJson()
 *  不含密码逻辑：身份来自页面 token 的 JWT 载荷。
 *  MIT License
 */
(function () {
'use strict';
/* ---- youth/endpoints.js ---- */
/**
 * 青春科大（young.ustc.edu.cn，智慧团学平台）后端接口清单。
 *
 * 全部挂在 `https://young.ustc.edu.cn/login/wisdom-group-learning-bg` 之下，
 * 请求头需要带 `X-Access-Token`（由登录接口返回）。
 * 路径与状态码来自平台前端 bundle 与实测响应。
 */
const API_PREFIX = '/login/wisdom-group-learning-bg';
const ENDPOINTS = {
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
};
/** 平台项目状态字典（statistics_item_status）。 */
const ITEM_STATUS_TEXT = {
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
const ITEM_STATUS_EFFECTIVE = new Set([32, 34, 40]);
/** 公示中 / 追加学时公示：学时在途，显示为 (+x)。 */
const ITEM_STATUS_PENDING = new Set([30, 31]);
/**
 * 学时申请中：项目已结束、学时还在走申请流程。
 * 平台这个阶段**没有**学时公示名单，也还没计入已发学时，所以要按项目有效学时补进在途。
 */
const ITEM_STATUS_APPLYING = new Set([33]);
/** 已报名、项目尚未结束：显示为「已报名但未结束」。 */
const ITEM_STATUS_ENROLLED_OPEN = new Set([26, 28]);
/** 项目已结束（含异常），不再产生新学时。 */
const ITEM_STATUS_FINISHED = new Set([-3, 32, 34, 35, 40]);
/** 把平台状态码归类。 */
function categorizeItemStatus(status) {
    const code = typeof status === 'string' ? Number(status) : status;
    if (code === undefined || code === null || Number.isNaN(code))
        return 'unknown';
    if (ITEM_STATUS_PENDING.has(code))
        return 'pending';
    if (ITEM_STATUS_APPLYING.has(code))
        return 'applying';
    if (ITEM_STATUS_ENROLLED_OPEN.has(code))
        return 'enrolled-open';
    if (ITEM_STATUS_EFFECTIVE.has(code))
        return 'effective';
    if (ITEM_STATUS_FINISHED.has(code))
        return 'finished';
    return 'unknown';
}
function itemStatusText(status) {
    const code = typeof status === 'string' ? Number(status) : status;
    if (code === undefined || code === null)
        return '';
    return ITEM_STATUS_TEXT[code] ?? String(code);
}
/** 兼容旧名：作品/申报审核状态文案。 */
const STATUS_TEXT = {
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
function statusText(code) {
    if (code === undefined || code === null)
        return '';
    return STATUS_TEXT[String(code)] ?? String(code);
}
/** 平台用英文模块键（d/z/t/m/l）。 */
const MODULE_KEYS = ['d', 'z', 't', 'm', 'l'];
const MODULE_NAMES = {
    d: '德',
    z: '智',
    t: '体',
    m: '美',
    l: '劳',
};

/* ---- model/credits.js ---- */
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
const MODULES = [
    { code: 'd', name: '德' },
    { code: 'z', name: '智' },
    { code: 't', name: '体' },
    { code: 'm', name: '美' },
    { code: 'l', name: '劳' },
];
/** 统一成一位小数，避免浮点误差污染展示。 */
function roundHours(value) {
    if (!Number.isFinite(value))
        return 0;
    return Math.round(value * 10) / 10;
}
function toHours(value) {
    if (typeof value === 'number')
        return Number.isFinite(value) ? value : 0;
    if (typeof value === 'string') {
        const n = Number(value.trim());
        return Number.isFinite(n) ? n : 0;
    }
    return 0;
}
/** 组装最终视图（纯函数）。 */
function buildSummary(input) {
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
        };
    });
    const others = pendingItems.filter((i) => !MODULES.some((m) => m.code === i.module));
    const othersEnrolled = enrolledItems.filter((i) => !MODULES.some((m) => m.code === i.module));
    if (others.length > 0 || othersEnrolled.length > 0) {
        warnings.push(`${others.length + othersEnrolled.length} 条记录的模块无法识别，未计入五育统计。`);
    }
    const sum = (pick) => roundHours(modules.reduce((s, m) => s + pick(m), 0));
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
const fmt = (n) => {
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
function formatModuleLine(module) {
    const pending = module.pending > 0 ? `（+${fmt(module.pending)}）` : '（+0）';
    const extras = (module.extras ?? []).map((e) => ` | ${e.text}`).join('');
    return `${module.name}：本学年 ${fmt(module.approvedThisYear)}${pending}| 已报名但未结束 ${fmt(module.enrolledOpen)} | 总 ${fmt(module.total)}${extras}`;
}
/**
 * 总数行：`总学时：58.5（+11.5）（已发放 58.5，本学年 58.5）`。
 * 前面的数字只放「已发放」，在途学时放进括号，和分模块行的 `本学年 61（+9）` 一致。
 */
function formatTotalLine(summary) {
    const { totals } = summary;
    // total = 基底 + 在途，所以基底直接由 total 反推，兼容 lifetime / active 两种口径
    const base = roundHours(totals.total - totals.pending);
    const pending = totals.pending > 0 ? `（+${fmt(totals.pending)}）` : '';
    return `总学时：${fmt(base)}${pending}（已发放 ${fmt(totals.approvedAllYears)}，本学年 ${fmt(totals.approvedThisYear)}）`;
}
/** 整块文本，可直接贴到状态栏 / 聊天窗口 / 小程序卡片。 */
function formatSummaryText(summary) {
    return [...summary.modules.map(formatModuleLine), formatTotalLine(summary)].join('\n');
}
/** 单行紧凑格式，适合窄屏或状态栏。 */
function formatSummaryCompact(summary) {
    const parts = summary.modules.map((m) => `${m.name}${fmt(m.approvedThisYear)}${m.pending > 0 ? `(+${fmt(m.pending)})` : ''}`);
    return `${parts.join(' ')} 总${fmt(summary.totals.total)}${summary.totals.pending > 0 ? `(含公示${fmt(summary.totals.pending)})` : ''}`;
}

/* ---- core/classify.js ---- */
/**
 * 纯逻辑：平台数据 → 归类结果。
 *
 * 这里刻意不引入任何 Node 内置模块，浏览器（WebView 注入脚本）与
 * 服务端（HTTP/CLI）共用同一份实现，保证两边算出来的学时完全一致。
 */


const MODULE_CODES = ['d', 'z', 't', 'm', 'l'];
/** 平台模块键归一化（兼容「德」等中文字面量）。 */
function normalizeModuleKey(raw) {
    if (!raw)
        return undefined;
    const key = raw.trim().toLowerCase();
    if (MODULE_CODES.includes(key))
        return key;
    const chinese = { 德: 'd', 智: 'z', 体: 't', 美: 'm', 劳: 'l' };
    return chinese[raw.trim()];
}
/** 平台返回的是北京时间墙钟，没带时区时必须按 +08:00 解释（否则在 UTC 机器上会偏移 8 小时）。 */
function toPlatformInstant(raw) {
    const s = raw.trim().replace(' ', 'T');
    if (!/^\d{4}-\d{2}-\d{2}/.test(s))
        return undefined;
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
function parsePlatformTime(value) {
    if (value === null || value === undefined || value === '')
        return undefined;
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
function inferAcademicYear(now = new Date(), timeZone = 'Asia/Shanghai') {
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
function matchesAcademicYear(label, academicYear) {
    if (!label)
        return false;
    const normalized = label
        .replace(/\s/g, '')
        .replace(/[—–~至]/g, '-')
        .replace(/学年|年度|年/g, '');
    if (normalized === academicYear)
        return true;
    const start = academicYear.split('-')[0] ?? '';
    return start !== '' && normalized === start;
}
/** 把一条报名 + 项目详情归类成展示所需的数据。 */
function classifyRegistration(registration, detail, _now) {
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
function resolvePublicityRow(rows, userCode) {
    if (rows.length === 0)
        return { inList: false };
    const mine = rows.filter((r) => {
        const code = r.userCode ?? r.userId;
        return code === undefined || code === userCode;
    });
    if (mine.length === 0)
        return { inList: false };
    const hours = roundHours(toHours(mine[0]?.hours ?? mine[0]?.customHours));
    return { inList: true, ...(hours > 0 ? { hours } : {}) };
}
/**
 * 从 JWT 载荷里取学号与过期时间（平台 token 就是 JWT，载荷含 username/exp）。
 * 不是 JWT 或解析失败时返回 undefined。
 */
function parseTokenClaims(token) {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1])
        return undefined;
    try {
        const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
        const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
        const claims = JSON.parse(new TextDecoder().decode(bytes));
        return {
            ...(typeof claims.username === 'string' ? { username: claims.username } : {}),
            ...(typeof claims.exp === 'number' ? { exp: claims.exp } : {}),
        };
    }
    catch {
        return undefined;
    }
}

/* ---- collector/index.js ---- */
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



const DEFAULT_BASE_URL = 'https://young.ustc.edu.cn';
const LOGIN_PATH = '/login/sc-wisdom-group-learning/';
function host() {
    const g = globalThis;
    return typeof g.window !== 'undefined' && g.window ? g.window : g;
}
function storage() {
    try {
        return host().localStorage ?? undefined;
    }
    catch {
        return undefined;
    }
}
/** 从 localStorage 里挑一个未过期的平台 JWT，并解出学号。 */
function findTokenFromStorage() {
    const ls = storage();
    if (!ls)
        return undefined;
    const now = Math.floor(Date.now() / 1000);
    const found = [];
    try {
        for (let i = 0; i < (ls.length ?? 0); i++) {
            const key = ls.key(i);
            if (!key)
                continue;
            const value = ls.getItem(key);
            if (typeof value !== 'string' || value.length < 20 || !value.startsWith('eyJ'))
                continue;
            if (!value.includes('.'))
                continue;
            const claims = parseTokenClaims(value);
            if (!claims)
                continue;
            if (claims.exp !== undefined && claims.exp < now)
                continue;
            found.push({ token: value, ...(claims.username ? { username: claims.username } : {}), ...(claims.exp ? { exp: claims.exp } : {}) });
        }
    }
    catch {
        return undefined;
    }
    // 优先选能看到学号的
    const best = found.find((f) => f.username) ?? found[0];
    return best ? { token: best.token, ...(best.username ? { username: best.username } : {}) } : undefined;
}
class LoginRequired extends Error {
}
class ApiFailure extends Error {
}
function makeRequester(baseUrl, token) {
    return async function request(path, query = {}) {
        const url = new URL(`${baseUrl}${API_PREFIX}${path}`);
        for (const [k, v] of Object.entries(query)) {
            if (v !== undefined && v !== '')
                url.searchParams.set(k, String(v));
        }
        let res;
        try {
            res = await fetch(url.toString(), {
                headers: { 'X-Access-Token': token, accept: 'application/json' },
                credentials: 'include',
            });
        }
        catch (error) {
            throw new ApiFailure(`网络请求失败：${error.message}`);
        }
        const text = await res.text();
        let body;
        try {
            body = JSON.parse(text);
        }
        catch {
            throw new ApiFailure(`接口返回非 JSON（HTTP ${res.status}）`);
        }
        if (body.success === false) {
            const message = body.message ?? `HTTP ${res.status}`;
            if (/token/i.test(message) || /登录/.test(message) || res.status === 401) {
                throw new LoginRequired(message);
            }
            throw new ApiFailure(message);
        }
        return (body.result ?? body);
    };
}
async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(Math.max(limit, 1), items.length || 1) }, async () => {
        while (cursor < items.length) {
            const index = cursor++;
            const item = items[index];
            out[index] = await fn(item);
        }
    });
    await Promise.all(workers);
    return out;
}
/** 主采集流程。 */
async function collect(options = {}) {
    const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    const loginUrl = `${baseUrl}${LOGIN_PATH}`;
    const discovered = options.token
        ? { token: options.token, ...(parseTokenClaims(options.token)?.username ? { username: parseTokenClaims(options.token).username } : {}) }
        : findTokenFromStorage();
    if (!discovered?.token) {
        return { ok: false, needLogin: true, loginUrl, reason: '页面里没有可用的登录 token' };
    }
    const username = discovered.username;
    if (!username) {
        return { ok: false, needLogin: true, loginUrl, reason: 'token 里没有学号信息（可能不是平台 token）' };
    }
    const request = makeRequester(baseUrl, discovered.token);
    const warnings = [];
    const academicYear = options.academicYear ?? inferAcademicYear();
    const verifyPublicity = options.verifyPublicity !== false;
    const concurrency = options.concurrency ?? 5;
    try {
        const modulePayload = await request(ENDPOINTS.moduleScoreAndHours, { userId: username });
        const years = await request(ENDPOINTS.userScoreHours, { userId: username }).catch(() => []);
        const registrations = await request(ENDPOINTS.myRegistrations, { userId: username, pageNo: 1, pageSize: 200 })
            .then((r) => (Array.isArray(r) ? r : (r.records ?? [])))
            .catch((error) => {
            warnings.push(`获取报名记录失败：${error.message}`);
            return [];
        });
        const itemIds = [...new Set(registrations.map((r) => r.itemId).filter(Boolean))];
        const details = await mapLimit(itemIds, concurrency, async (id) => {
            try {
                return await request(ENDPOINTS.itemById, { id });
            }
            catch {
                return undefined;
            }
        });
        const detailMap = new Map();
        itemIds.forEach((id, i) => {
            const d = details[i];
            if (d)
                detailMap.set(id, d);
        });
        const now = new Date();
        const pendingItems = [];
        const enrolledItems = [];
        const excluded = [];
        for (const reg of registrations) {
            const detail = detailMap.get(reg.itemId);
            const info = classifyRegistration(reg, detail, now);
            if (!info.module)
                continue;
            if (info.category === 'pending') {
                let hours = info.hours;
                let verified = false;
                if (verifyPublicity) {
                    try {
                        const rows = await request(ENDPOINTS.publicityHours, {
                            itemId: reg.itemId,
                            userCode: username,
                            pageNo: 1,
                            pageSize: 1,
                        });
                        const list = Array.isArray(rows) ? rows : (rows.records ?? []);
                        const verdict = resolvePublicityRow(list, username);
                        if (verdict && verdict.inList === false) {
                            excluded.push(info.title);
                            continue;
                        }
                        if (verdict?.inList) {
                            verified = true;
                            if (verdict.hours !== undefined)
                                hours = verdict.hours;
                        }
                    }
                    catch {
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
            }
            else if (info.category === 'applying') {
                // 学时申请中：平台没有公示名单，也还没计入已发学时，按项目有效学时补进在途
                pendingItems.push({
                    title: info.title,
                    module: info.module,
                    hours: info.hours,
                    status: info.statusText,
                    source: 'credit-apply',
                    verifiedByPublicityList: false,
                });
            }
            else if (info.category === 'enrolled-open') {
                const endAt = parsePlatformTime(detail?.et);
                if (endAt && endAt.getTime() < now.getTime())
                    continue;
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
            warnings.push(`${excluded.length} 个「学时公示中」项目里没有你的公示记录，已不计入：\n` +
                excluded.map((title) => `  - ${title}`).join('\n'));
        }
        const summary = buildSummary({
            student: { username },
            academicYear,
            approvedThisYear: modulePayload.hours ?? {},
            approvedAllYears: years.length
                ? Object.fromEntries(['d', 'z', 't', 'm', 'l'].map((code) => [
                    code,
                    years.reduce((sum, y) => sum +
                        (y.itemMap?.[code] ?? []).reduce((s, item) => s + Number(item.hours ?? 0), 0), 0),
                ]))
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
    }
    catch (error) {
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
async function collectJson(options = {}) {
    return JSON.stringify(await collect(options));
}
/** 采集完成后回调原生注入的桥：window.NativeBridge.onCollectResult(id, json)。 */
async function collectWithCallback(callbackId, options = {}) {
    const json = await collectJson(options);
    const bridge = host().NativeBridge;
    if (bridge?.onCollectResult) {
        try {
            bridge.onCollectResult(callbackId, json);
        }
        catch {
            /* 回调失败不影响返回值 */
        }
    }
}
const version = '0.3.0';
const api = { version, collect, collectJson, collectWithCallback, findTokenFromStorage };
host().SecondClassPlus = api;
})();
