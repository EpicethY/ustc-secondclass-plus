/**
 * token 存储与过期判定单测。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  clearStoredToken,
  isTokenExpired,
  loadStoredToken,
  saveStoredToken,
} from '../src/setup/token-store.ts';
import { findBrowsers } from '../src/setup/browser-login.ts';

function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) =>
    Buffer.from(JSON.stringify(o), 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${b64({ alg: 'HS256' })}.${b64(payload)}.sig`;
}

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scp-token-'));
  return { dir, file: path.join(dir, 'token.json') };
}

test('token 文件：保存后可读回，清除后消失', () => {
  const { dir, file } = tmp();
  assert.equal(loadStoredToken(file), undefined);
  saveStoredToken({ token: 'abc', expiresAt: 123, username: 'PB1', source: 'browser' }, file);
  const loaded = loadStoredToken(file);
  assert.equal(loaded?.token, 'abc');
  assert.equal(loaded?.username, 'PB1');
  assert.equal(loaded?.source, 'browser');
  assert.equal(clearStoredToken(file), true);
  assert.equal(loadStoredToken(file), undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('token 文件：损坏内容视为未配置', () => {
  const { dir, file } = tmp();
  fs.writeFileSync(file, 'not json', 'utf8');
  assert.equal(loadStoredToken(file), undefined);
  fs.writeFileSync(file, JSON.stringify({ nothing: true }), 'utf8');
  assert.equal(loadStoredToken(file), undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('isTokenExpired 依据 JWT exp 判断', () => {
  const future = Math.floor(Date.now() / 1000) + 3600;
  const past = Math.floor(Date.now() / 1000) - 10;
  assert.equal(isTokenExpired(jwt({ username: 'PB1', exp: future })), false);
  assert.equal(isTokenExpired(jwt({ username: 'PB1', exp: past })), true);
  assert.equal(isTokenExpired('not-a-jwt'), false, '解析不出 exp 时交给接口判定');
});

test('findBrowsers 返回数组（无浏览器时为空，不抛错）', () => {
  const list = findBrowsers();
  assert.ok(Array.isArray(list));
  for (const p of list) assert.ok(fs.existsSync(p));
});
