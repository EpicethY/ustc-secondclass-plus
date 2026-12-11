/**
 * 阳光跑 → 体学时 换算与展示。
 *
 * 规则：前 30 次不计；第 31 次起每累计 3 km 记 1 学时，余量保留。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  convertSunrun,
  formatSunrunExtra,
  parseSunrunRecords,
  type SunrunRun,
} from '../src/sunrun/convert.ts';
import { buildSummary, formatModuleLine } from '../src/model/credits.ts';

const run = (distanceKm: number, date?: string): SunrunRun =>
  date === undefined ? { distanceKm } : { distanceKm, date };
const many = (count: number, km: number): SunrunRun[] =>
  Array.from({ length: count }, (_, i) => run(km, `2026-10-${String((i % 28) + 1).padStart(2, '0')}T07:00:00+08:00`));

test('前 30 次不计学时，显示「阳光跑折算 0」', () => {
  const c = convertSunrun(many(30, 5));
  assert.equal(c.totalRuns, 30);
  assert.equal(c.countedRuns, 0);
  assert.equal(c.hours, 0);
  assert.equal(c.countedKm, 0);
  assert.equal(formatSunrunExtra(c), '阳光跑折算 0');
});

test('一次都没跑也显示 0，而不是整段消失', () => {
  const c = convertSunrun([]);
  assert.equal(c.totalRuns, 0);
  assert.equal(formatSunrunExtra(c), '阳光跑折算 0');
});

test('第 31 次起每 3km 记 1 学时', () => {
  const c = convertSunrun([...many(30, 5), run(3)]);
  assert.equal(c.countedRuns, 1);
  assert.equal(c.countedKm, 3);
  assert.equal(c.hours, 1);
  assert.equal(c.remainderKm, 0);
  assert.equal(formatSunrunExtra(c), '阳光跑折算 1学时');
});

test('保留余量里程（展示 +1.25km）', () => {
  const c = convertSunrun([...many(30, 5), run(4.25)]);
  assert.equal(c.hours, 1);
  assert.equal(c.remainderKm, 1.25);
  assert.equal(c.kmToNextHour, 1.75);
  assert.equal(formatSunrunExtra(c), '阳光跑折算 1学时+1.25km');
});

test('里程跨多次累加，凑满 3km 进位', () => {
  // 30 次之后：2 + 2 + 2 = 6km → 2 学时
  const c = convertSunrun([...many(30, 5), run(2), run(2), run(2)]);
  assert.equal(c.countedRuns, 3);
  assert.equal(c.countedKm, 6);
  assert.equal(c.hours, 2);
  assert.equal(c.remainderKm, 0);
  assert.equal(formatSunrunExtra(c), '阳光跑折算 2学时');
});

test('浮点里程不会算错（3.1km → 1学时+0.1km）', () => {
  const c = convertSunrun([...many(30, 5), run(3.1)]);
  assert.equal(c.hours, 1);
  assert.equal(c.remainderKm, 0.1);
});

test('按时间排序后再数第 31 次', () => {
  // 把一次 3km 的跑步放到最前面（时间最早），它应被算进前 30 次而不计学时
  const runs = [run(3, '2026-09-01T07:00:00+08:00'), ...many(30, 4)];
  const c = convertSunrun(runs);
  assert.equal(c.totalRuns, 31);
  assert.equal(c.countedRuns, 1);
  // 排序后最后一条是 many(30,4) 里最晚的一条，4km → 1 学时 + 1km
  assert.equal(c.hours, 1);
  assert.equal(c.remainderKm, 1);
});

test('无效距离被过滤（0 / 负数 / 非数字）', () => {
  const c = convertSunrun([...many(30, 5), run(0), run(-2), run(Number.NaN), run(3)]);
  assert.equal(c.totalRuns, 31);
  assert.equal(c.hours, 1);
});

test('规则可调（免费次数、每学时公里数）', () => {
  const c = convertSunrun([run(5), run(5)], { freeRuns: 0, kmPerHour: 2 });
  assert.equal(c.countedRuns, 2);
  assert.equal(c.countedKm, 10);
  assert.equal(c.hours, 5);
});

test('parseSunrunRecords 容忍多种字段名与包装', () => {
  const list = parseSunrunRecords([
    { distanceKm: 3.2, date: '2026-12-01 07:10:00' },
    { distance: '2.5' },
    { mileage: 1 },
    { km: 4, beginTime: '2026-12-02 07:00:00' },
    { nothing: 1 },
  ]);
  assert.equal(list.length, 4);
  assert.equal(list[0]?.distanceKm, 3.2);
  assert.equal(list[1]?.distanceKm, 2.5);
  assert.equal(list[3]?.date, '2026-12-02 07:00:00');
  assert.equal(parseSunrunRecords({ runs: [{ distanceKm: 3 }] }).length, 1);
  assert.deepEqual(parseSunrunRecords({}), []);
});

test('HTTP 接口结构：buildSunrunPayload 给出任务、逐次记录与折算', async () => {
  const { buildSunrunPayload } = await import('../src/sunrun/client.ts');
  const runs = [...many(30, 5), run(4.25, '2026-12-01')];
  const conversion = convertSunrun(runs);
  const payload = buildSunrunPayload(
    {
      taskId: '21',
      taskName: '示例阳光跑任务',
      startDate: '2026-09-14',
      endDate: '2027-01-03',
      runs,
      totalDistanceKm: 9.02,
      fetchedAt: '2026-12-08T10:00:00.000Z',
    },
    conversion,
  );

  assert.equal(payload.ok, true);
  assert.equal(payload.task.id, '21');
  assert.equal(payload.totals.runs, 31);
  assert.equal(payload.totals.countedRuns, 1);
  assert.equal(payload.totals.countedKm, 4.25);
  assert.equal(payload.conversion.hours, 1);
  assert.equal(payload.conversion.remainderKm, 1.25);
  assert.equal(payload.conversion.freeRuns, 30);
  assert.equal(payload.conversion.kmPerHour, 3);
  assert.match(payload.conversion.rule, /第 31 次起/);
  assert.equal(payload.text, '阳光跑折算 1学时+1.25km');
  assert.equal(payload.runs.length, 31);
  assert.ok(JSON.stringify(payload).includes('"fetchedAt"'));
});

test('登录态失效时给出重新登录的建议', async () => {
  const { SUNRUN_RELOGIN_HINT, SunrunError } = await import('../src/sunrun/client.ts');
  assert.match(SUNRUN_RELOGIN_HINT, /重新登录/);
  assert.match(SUNRUN_RELOGIN_HINT, /npm run login/);
  const error = new SunrunError(SUNRUN_RELOGIN_HINT, 'expired');
  assert.equal(error.stage, 'expired');
  assert.match(error.message, /几小时到一天/);
});

test('展示行追加阳光跑折算，且不改变「总」', () => {
  const conversion = convertSunrun([...many(30, 5), run(4.25)]);
  const summary = buildSummary({
    student: { username: 'PB21000000' },
    academicYear: '2026-2027',
    approvedThisYear: { t: 12 },
    pendingItems: [],
    enrolledItems: [],
    extras: {
      t: [
        {
          kind: 'sunrun',
          text: formatSunrunExtra(conversion),
          hours: conversion.hours,
          detail: { countedRuns: conversion.countedRuns },
        },
      ],
    },
  });
  const body = summary.modules.find((m) => m.code === 't')!;
  assert.equal(body.total, 12, '阳光跑折算不进总学时');
  assert.match(formatModuleLine(body), /总 12 \| 阳光跑折算 1学时\+1\.25km$/);
  // 其它模块没有该片段
  const other = summary.modules.find((m) => m.code === 'd')!;
  assert.doesNotMatch(formatModuleLine(other), /阳光跑/);
});
