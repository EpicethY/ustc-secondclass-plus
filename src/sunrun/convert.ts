/**
 * 阳光跑 → 体学时 换算（纯函数）。
 *
 * 学校规则（已确认部分）：
 *   - 前 30 次跑步不计学时；
 *   - 从第 31 次（含）起，每累计 3 km 记 1 个体学时；
 *   - 不满 3 km 的余量保留，凑够再进一学时（所以展示上会有「+1.25km」）。
 *
 * 注意：这是**折算参考值**，不是平台认定学时，展示时不并入「总」。
 */
import { parsePlatformTime } from '../core/classify.ts';

export interface SunrunRun {
  /** 本次跑步距离（公里） */
  distanceKm: number;
  /** 跑步时间，平台原样字符串或 ISO；缺省时按输入顺序处理 */
  date?: string;
}

export interface SunrunRule {
  /** 前多少次不计学时，默认 30 */
  freeRuns?: number;
  /** 每多少公里折 1 学时，默认 3 */
  kmPerHour?: number;
}

export interface SunrunConversion {
  /** 有效跑步总次数（已过滤无效距离） */
  totalRuns: number;
  /** 计入学时的次数（第 freeRuns+1 次起） */
  countedRuns: number;
  /** 不计学时的次数 */
  skippedRuns: number;
  /** 计入学时的总里程 */
  countedKm: number;
  /** 折算学时（整数） */
  hours: number;
  /** 未满 1 学时的余量里程 */
  remainderKm: number;
  /** 再跑多少公里可多 1 学时 */
  kmToNextHour: number;
  freeRuns: number;
  kmPerHour: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** 把跑步记录按时间排序（无日期时保持输入顺序）。 */
function sortByTime(runs: readonly SunrunRun[]): SunrunRun[] {
  return runs
    .map((run, index) => ({ run, index, at: run.date ? parsePlatformTime(run.date)?.getTime() : undefined }))
    .sort((a, b) => {
      if (a.at === undefined || b.at === undefined) return a.index - b.index;
      return a.at - b.at;
    })
    .map((x) => x.run);
}

export function convertSunrun(
  runs: readonly SunrunRun[],
  rule: SunrunRule = {},
): SunrunConversion {
  const freeRuns = rule.freeRuns ?? 30;
  const kmPerHour = rule.kmPerHour ?? 3;

  const valid = runs.filter((r) => Number.isFinite(r.distanceKm) && r.distanceKm > 0);
  const ordered = sortByTime(valid);
  const counted = ordered.slice(freeRuns);
  const countedKm = round2(counted.reduce((sum, r) => sum + r.distanceKm, 0));
  const hours = Math.floor(countedKm / kmPerHour + 1e-9);
  const remainderKm = round2(countedKm - hours * kmPerHour);

  return {
    totalRuns: ordered.length,
    countedRuns: counted.length,
    skippedRuns: Math.min(freeRuns, ordered.length),
    countedKm,
    hours,
    remainderKm,
    kmToNextHour: round2(kmPerHour - remainderKm),
    freeRuns,
    kmPerHour,
  };
}

/**
 * 展示片段：`阳光跑折算 3学时+1.25km`。
 *
 * 次数还不够（未满 30 次、尚无计入学时的记录）时直接显示 `阳光跑折算 0`，
 * 让「本学年 0」可解释，而不是整段消失。
 */
export function formatSunrunExtra(conversion: SunrunConversion): string {
  if (conversion.countedRuns === 0) return '阳光跑折算 0';
  const hours = `${conversion.hours}学时`;
  if (conversion.remainderKm === 0) return `阳光跑折算 ${hours}`;
  return `阳光跑折算 ${hours}+${conversion.remainderKm}km`;
}

/** 解析一批原始记录的 JSON（容忍 `{runs:[...]}` 或直接数组）。 */
export function parseSunrunRecords(raw: unknown): SunrunRun[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { runs?: unknown }).runs)
      ? ((raw as { runs: unknown[] }).runs)
      : [];
  const out: SunrunRun[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const distance = Number(rec.distanceKm ?? rec.distance ?? rec.km ?? rec.mileage);
    if (!Number.isFinite(distance)) continue;
    const date = rec.date ?? rec.beginTime ?? rec.startTime ?? rec.time;
    out.push({ distanceKm: distance, ...(typeof date === 'string' ? { date } : {}) });
  }
  return out;
}
