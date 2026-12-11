/**
 * 平台数据适配的纯函数测试：状态归类、时间解析、CAS 密码加密。
 * 这些逻辑决定了「公示中 / 已报名未结束」算得对不对，必须有覆盖。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv } from 'node:crypto';
import {
  categorizeItemStatus,
  itemStatusText,
  ITEM_STATUS_TEXT,
} from '../src/youth/endpoints.ts';
import {
  classifyRegistration,
  inferAcademicYear,
  matchesAcademicYear,
  parsePlatformTime,
  resolvePublicityRow,
  type ItemDetail,
  type RegistrationRow,
} from '../src/service.ts';
import { encryptPassword, extractHiddenValue } from '../src/auth/cas.ts';
import { buildSummary } from '../src/model/credits.ts';
import { toApiPayload, toDataPayload } from '../src/api/server.ts';

test('项目状态归类：30/31 是公示中，33 是学时申请中，26/28 是报名未结束，34/40 已发放', () => {
  assert.equal(categorizeItemStatus(30), 'pending');
  assert.equal(categorizeItemStatus(31), 'pending');
  assert.equal(categorizeItemStatus(33), 'applying', '33 学时申请中还没计入已发学时');
  assert.equal(categorizeItemStatus(26), 'enrolled-open');
  assert.equal(categorizeItemStatus(28), 'enrolled-open');
  assert.equal(categorizeItemStatus(40), 'effective');
  assert.equal(categorizeItemStatus(34), 'effective', '34 学时审核通过已在平台数字里');
  assert.equal(categorizeItemStatus(-3), 'finished');
  assert.equal(categorizeItemStatus('33'), 'applying');
  assert.equal(categorizeItemStatus('30'), 'pending');
  assert.equal(categorizeItemStatus(null), 'unknown');
});

test('状态文案与平台字典一致', () => {
  assert.equal(itemStatusText(30), '学时公示中');
  assert.equal(itemStatusText(31), '追加学时公示');
  assert.equal(itemStatusText(26), '报名中');
  assert.equal(itemStatusText(999), '999');
  assert.equal(ITEM_STATUS_TEXT[32], '公示已结束');
});

test('classifyRegistration：公示中项目按 validHour 计', () => {
  const reg: RegistrationRow = { itemId: 'i1', itemHours: 3 };
  const detail: ItemDetail = {
    itemName: '配音专场演出',
    module: 'm',
    itemStatus: 30,
    validHour: 2.5,
    et: '2026-12-04 21:30:00',
  };
  const info = classifyRegistration(reg, detail, new Date('2026-12-07T05:00:00Z'));
  assert.equal(info.category, 'pending');
  assert.equal(info.module, 'm');
  assert.equal(info.hours, 2.5);
  assert.equal(info.statusText, '学时公示中');
});

test('classifyRegistration：学时申请中（33）按 validHour 计、不查公示名单', () => {
  const reg: RegistrationRow = { itemId: 'i3', itemHours: 3 };
  const detail: ItemDetail = {
    itemName: '滨湖国家公园劳育课程',
    module: 'l',
    itemStatus: 33,
    validHour: 3,
    et: '2026-12-06 12:00:00',
  };
  const info = classifyRegistration(reg, detail, new Date('2026-12-11T05:00:00Z'));
  assert.equal(info.category, 'applying');
  assert.equal(info.hours, 3);
  assert.equal(info.statusText, '学时申请中');
});

test('classifyRegistration：缺 validHour 时回退到报名学时', () => {
  const info = classifyRegistration({ itemId: 'i2', itemHours: 4 }, { itemStatus: 30, module: 'z' }, new Date());
  assert.equal(info.hours, 4);
});

test('parsePlatformTime 把不带时区的墙钟按北京时间解释（不依赖本机时区）', () => {
  assert.equal(parsePlatformTime('2026-12-06 12:00:00')?.toISOString(), '2026-12-06T04:00:00.000Z');
  assert.equal(parsePlatformTime('2026-12-06T12:00:00')?.toISOString(), '2026-12-06T04:00:00.000Z');
  assert.equal(parsePlatformTime('2026-12-06')?.toISOString(), '2026-12-05T16:00:00.000Z');
  // 已带时区就不该再补 +08:00
  assert.equal(parsePlatformTime('2026-12-06T12:00:00Z')?.toISOString(), '2026-12-06T12:00:00.000Z');
  assert.equal(parsePlatformTime('2026-12-06T12:00:00+08:00')?.toISOString(), '2026-12-06T04:00:00.000Z');
  // 时间戳：13 位是毫秒，10 位是秒
  assert.equal(parsePlatformTime(1796362319000)?.getTime(), 1796362319000);
  assert.equal(parsePlatformTime('1796362319000')?.getTime(), 1796362319000);
  assert.equal(parsePlatformTime('1796362319')?.getTime(), 1796362319000);
  assert.equal(parsePlatformTime(''), undefined);
  assert.equal(parsePlatformTime('不是时间'), undefined);
});

test('学年推断按 9 月 1 日切分', () => {
  assert.equal(inferAcademicYear(new Date('2026-09-01T00:00:00+08:00')), '2026-2027');
  assert.equal(inferAcademicYear(new Date('2026-08-31T23:59:00+08:00')), '2025-2026');
  assert.equal(matchesAcademicYear('2026-2027', '2026-2027'), true);
  assert.equal(matchesAcademicYear('2025-2026学年', '2026-2027'), false);
});

test('CAS 密码加密：AES-128-ECB 可逆且不含明文', () => {
  const key = Buffer.from('QwjGJXuyxqUJi0ZxZlqqgA==', 'base64');
  const enc = encryptPassword('p@ssw0rd', 'QwjGJXuyxqUJi0ZxZlqqgA==');
  assert.notEqual(enc, 'p@ssw0rd');
  const decipher = createDecipheriv('aes-128-ecb', key, null);
  const decoded = Buffer.concat([
    decipher.update(Buffer.from(enc, 'base64')),
    decipher.final(),
  ]).toString('utf8');
  assert.equal(decoded, 'p@ssw0rd');
});

test('extractHiddenValue 从登录页取隐藏字段', () => {
  const html = `<p id="login-croypto">ABC==</p><p id="login-page-flowkey">uuid_key</p>`;
  assert.equal(extractHiddenValue(html, 'login-croypto'), 'ABC==');
  assert.equal(extractHiddenValue(html, 'login-page-flowkey'), 'uuid_key');
  assert.equal(extractHiddenValue(html, 'missing'), '');
});

test('公示名单：命中本人则取名单学时', () => {
  const rows = [{ userCode: 'PB1', hours: '2.5', customHours: 3 }];
  assert.deepEqual(resolvePublicityRow(rows, 'PB1'), { inList: true, hours: 2.5 });
});

test('公示名单：没有本人则明确判定为不在名单', () => {
  const rows = [{ userCode: 'PB2', hours: '2.5' }];
  assert.deepEqual(resolvePublicityRow(rows, 'PB1'), { inList: false });
  assert.deepEqual(resolvePublicityRow([], 'PB1'), { inList: false });
});

test('公示名单：hours 缺失时回退 customHours', () => {
  assert.deepEqual(resolvePublicityRow([{ userCode: 'PB1', hours: null, customHours: 4 }], 'PB1'), {
    inList: true,
    hours: 4,
  });
});

test('公示名单：服务端未按 userCode 过滤时也不误判', () => {
  const rows = [{ userCode: 'PB1', hours: 1 }, { userCode: 'PB2', hours: 9 }];
  assert.deepEqual(resolvePublicityRow(rows, 'PB2'), { inList: true, hours: 9 });
});

test('纯数据响应不含展示字段，完整响应含文本', () => {
  const summary = buildSummary({
    student: { username: 'PB1' },
    academicYear: '2026-2027',
    approvedThisYear: { d: 3 },
  });
  const data = toDataPayload(summary);
  assert.equal('text' in data, false);
  assert.equal('compact' in data, false);
  assert.equal('lines' in data, false);
  assert.equal(data.totals.total, 3);

  const full = toApiPayload(summary);
  assert.equal(typeof full.text, 'string');
  assert.equal(typeof full.compact, 'string');
  assert.equal(full.lines.length, 5);
});
