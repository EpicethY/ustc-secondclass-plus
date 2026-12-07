/**
 * 首次配置相关单测：凭据文件读写、配置页渲染、loopback 判定。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadStoredCredentials, saveStoredCredentials, clearStoredCredentials, hasStoredCredentials } from '../src/setup/credentials.ts';
import { renderSetupPage } from '../src/setup/page.ts';
import { isLoopback } from '../src/api/server.ts';

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scp-test-'));
  return { dir, file: path.join(dir, 'credentials.json') };
}

test('凭据文件：保存后能读回，清除后消失', () => {
  const { dir, file } = tempStore();
  assert.equal(hasStoredCredentials(file), false);
  saveStoredCredentials('PB21000000', 'secret', file);
  const loaded = loadStoredCredentials(file);
  assert.equal(loaded?.username, 'PB21000000');
  assert.equal(loaded?.password, 'secret');
  assert.equal(hasStoredCredentials(file), true);
  assert.equal(clearStoredCredentials(file), true);
  assert.equal(loadStoredCredentials(file), undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('凭据文件：损坏或字段缺失时视为未配置', () => {
  const { dir, file } = tempStore();
  fs.writeFileSync(file, '{ not json', 'utf8');
  assert.equal(loadStoredCredentials(file), undefined);
  fs.writeFileSync(file, JSON.stringify({ username: 'x' }), 'utf8');
  assert.equal(loadStoredCredentials(file), undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('配置页：包含表单与一次性令牌，且不泄露密码字段', () => {
  const html = renderSetupPage({ token: 'abc-123_XYZ' });
  assert.ok(html.includes('登录并保存'));
  assert.ok(html.includes('abc-123_XYZ'));
  assert.ok(html.includes('type="password"'));
  assert.ok(html.includes('/api/setup/login'));
});

test('配置页：令牌里的特殊字符被过滤，当前用户被脱敏', () => {
  const html = renderSetupPage({ token: 'a<b>"c', currentUser: 'PB21000000' });
  assert.ok(!html.includes('<b>'), '令牌不能原样注入 HTML');
  assert.ok(html.includes('PB2***00'), '学号应脱敏展示');
});

test('isLoopback 只识别本机地址', () => {
  const fake = (addr: string) => ({ socket: { remoteAddress: addr } }) as never;
  assert.equal(isLoopback(fake('127.0.0.1')), true);
  assert.equal(isLoopback(fake('::1')), true);
  assert.equal(isLoopback(fake('::ffff:127.0.0.1')), true);
  assert.equal(isLoopback(fake('192.168.1.5')), false);
  assert.equal(isLoopback(fake('')), false);
});
