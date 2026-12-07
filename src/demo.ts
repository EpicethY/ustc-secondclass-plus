/**
 * 演示数据：没有账号也能跑通整条链路（CLI / HTTP / 前端联调）。
 *
 * 用 `node src/cli.ts summary --demo` 或 `node src/cli.ts serve --demo` 查看效果。
 */
import { buildSummary, type CreditSummary } from './model/credits.ts';

export function createDemoSummary(now = new Date()): CreditSummary {
  const startYear = now.getMonth() + 1 >= 9 ? now.getFullYear() : now.getFullYear() - 1;
  return buildSummary({
    student: { username: 'PB00000000', realname: '示例同学', college: '少年班学院' },
    academicYear: `${startYear}-${startYear + 1}`,
    approvedThisYear: { d: 10, z: 12.5, t: 6, m: 4, l: 2 },
    approvedAllYears: { d: 18, z: 21, t: 9, m: 7, l: 5 },
    pendingItems: [
      { title: '校园歌手大赛（结项公示）', module: 'd', hours: 3, status: '已公示', source: 'project-publicity' },
      { title: '数学建模校赛（追加学时公示）', module: 'z', hours: 2.5, status: '已公示', source: 'extra-publicity' },
      { title: '志愿服务时长认定', module: 'l', hours: 1, status: '待审核', source: 'credit-apply' },
    ],
    enrolledItems: [
      { title: '冬季长跑打卡', module: 't', hours: 2, status: '已报名', endTime: '2026-12-20' },
      { title: '校园摄影展', module: 'm', hours: 1.5, status: '已报名', endTime: '2027-01-05' },
    ],
    totalMode: 'lifetime',
    warnings: [],
    now,
  });
}

/** 供 API 层使用的服务接口（真实实现与演示实现共用）。 */
export interface SummaryProvider {
  getSummary(options?: { refresh?: boolean }): Promise<CreditSummary>;
}

export function createDemoService(): SummaryProvider {
  const summary = createDemoSummary();
  return {
    getSummary: async () => summary,
  };
}
