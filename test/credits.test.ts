/**
 * 领域模型单测：展示格式与合计口径是用户直接看到的东西，必须锁住。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSummary,
  formatModuleLine,
  formatSummaryCompact,
  formatSummaryText,
  roundHours,
  toHours,
  type EnrolledOpenItem,
  type PendingHourItem,
} from '../src/model/credits.ts';

const pendingItems: PendingHourItem[] = [
  { title: '校园歌手大赛', module: 'd', hours: 3, status: '已公示', source: 'project-publicity' },
  { title: '数学建模校赛', module: 'z', hours: 2.5, status: '待审核', source: 'credit-apply' },
];

const enrolledItems: EnrolledOpenItem[] = [
  { title: '冬季长跑', module: 't', hours: 2, status: '已报名' },
];

test('buildSummary 汇总本学年、公示、已报名未结束', () => {
  const summary = buildSummary({
    student: { username: 'PB21000000', realname: '张三' },
    academicYear: '2026-2027',
    approvedThisYear: { d: 10, z: 12.5, t: 0, m: 0, l: 0 },
    approvedAllYears: { d: 20, z: 20, t: 5, m: 4, l: 3 },
    pendingItems,
    enrolledItems,
    totalMode: 'lifetime',
    now: new Date('2026-12-07T00:00:00Z'),
  });

  const de = summary.modules.find((m) => m.code === 'd')!;
  assert.equal(de.approvedThisYear, 10);
  assert.equal(de.pending, 3);
  assert.equal(de.enrolledOpen, 0);
  // 总 = 历年已发放(20) + 公示中(3)
  assert.equal(de.total, 23);

  const zhi = summary.modules.find((m) => m.code === 'z')!;
  assert.equal(zhi.approvedThisYear, 12.5);
  assert.equal(zhi.pending, 2.5);
  assert.equal(zhi.total, 22.5);

  const ti = summary.modules.find((m) => m.code === 't')!;
  assert.equal(ti.enrolledOpen, 2);
  // 已报名未结束不计入总
  assert.equal(ti.total, 5);

  assert.equal(summary.totals.approvedThisYear, 22.5);
  assert.equal(summary.totals.pending, 5.5);
  assert.equal(summary.totals.enrolledOpen, 2);
  assert.equal(summary.totals.approvedAllYears, 52);
  assert.equal(summary.totals.total, 57.5);
});

test('total 只含已发放与公示中，不含已报名未结束', () => {
  const summary = buildSummary({
    student: {},
    academicYear: '2026-2027',
    approvedThisYear: { d: 1 },
    enrolledItems: [{ title: 'x', module: 'd', hours: 99 }],
    pendingItems: [{ title: 'y', module: 'd', hours: 2, status: '已公示', source: 'project-publicity' }],
  });
  assert.equal(summary.modules[0]!.enrolledOpen, 99);
  assert.equal(summary.modules[0]!.total, 3);
});

test('totalMode=lifetime 使用历年累计', () => {
  const summary = buildSummary({
    student: {},
    academicYear: '2026-2027',
    approvedThisYear: { d: 10 },
    approvedAllYears: { d: 30 },
    totalMode: 'lifetime',
  });
  assert.equal(summary.modules[0]!.total, 30);
});

test('展示行与用户要求的格式一致', () => {
  const summary = buildSummary({
    student: {},
    academicYear: '2026-2027',
    approvedThisYear: { d: 10, z: 12.5 },
    pendingItems,
    enrolledItems,
  });
  const lines = formatSummaryText(summary).split('\n');
  assert.equal(lines[0], '德：本学年 10（+3）| 已报名但未结束 0 | 总 13');
  assert.equal(lines[1], '智：本学年 12.5（+2.5）| 已报名但未结束 0 | 总 15');
  assert.equal(lines[2], '体：本学年 0（+0）| 已报名但未结束 2 | 总 0');
  assert.equal(lines[5], '总学时：28（其中公示中 5.5）（已发放 22.5，本学年 22.5）');
});

test('无公示学时时不显示括号', () => {
  const summary = buildSummary({
    student: {},
    academicYear: '2026-2027',
    approvedThisYear: { d: 4 },
  });
  assert.equal(summary.modules[0]!.pending, 0);
  assert.match(formatModuleLine(summary.modules[0]!), /本学年 4（\+0）/);
});

test('紧凑格式用于窄屏', () => {
  const summary = buildSummary({
    student: {},
    academicYear: '2026-2027',
    approvedThisYear: { d: 10, z: 12.5 },
    pendingItems,
  });
  assert.equal(formatSummaryCompact(summary), '德10(+3) 智12.5(+2.5) 体0 美0 劳0 总28(含公示5.5)');
});

test('未知模块不会丢数据，但会给出 warning', () => {
  const summary = buildSummary({
    student: {},
    academicYear: '2026-2027',
    approvedThisYear: {},
    pendingItems: [{ title: 'x', module: 'unknown' as never, hours: 1, status: '已公示', source: 'unknown' }],
  });
  assert.equal(summary.warnings.length, 1);
});

test('roundHours 处理浮点误差', () => {
  assert.equal(roundHours(0.1 + 0.2), 0.3);
  assert.equal(roundHours(2.05), 2.1);
  assert.equal(toHours('3.5'), 3.5);
  assert.equal(toHours(null), 0);
  assert.equal(toHours('abc'), 0);
});
