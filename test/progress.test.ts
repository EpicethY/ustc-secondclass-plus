/**
 * 进度提示的宽度计算（CJK 全角占 2 列，闭眼按字符数清行会留下残影）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayWidth } from '../src/term.ts';

test('displayWidth：ASCII 每字符 1 列', () => {
  assert.equal(displayWidth('abc'), 3);
  assert.equal(displayWidth(''), 0);
  assert.equal(displayWidth('a b'), 3);
});

test('displayWidth：中文与全角符号每字符 2 列', () => {
  assert.equal(displayWidth('中文'), 4);
  assert.equal(displayWidth('（+0）'), 6);
  assert.equal(displayWidth('德：本学年'), 10);
});

test('displayWidth：中英混排按列累加，且大于字符数', () => {
  const line = '正在获取学时… 已等待 13s ';
  const chars = [...line].length;
  assert.ok(displayWidth(line) > chars, '含中文时显示宽度应大于字符数');
  assert.equal(displayWidth('a中'), 3);
});
