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
import { findBrowsers, SCAN_STORAGE_SCRIPT } from '../src/setup/browser-login.ts';
import { SessionManager } from '../src/auth/index.ts';
import { createLogger } from '../src/logger.ts';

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
  saveStoredToken(
    {
      token: 'abc',
      expiresAt: 123,
      username: 'PB1',
      source: 'browser',
      casCookies: { SESSION: 's1', SOURCEID_TGC: 't1' },
    },
    file,
  );
  const loaded = loadStoredToken(file);
  assert.equal(loaded?.token, 'abc');
  assert.equal(loaded?.username, 'PB1');
  assert.equal(loaded?.source, 'browser');
  assert.deepEqual(loaded?.casCookies, { SESSION: 's1', SOURCEID_TGC: 't1' });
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

test('页面扫描脚本：能从包装过的 JSON 里抽出 JWT（localStorage 与 sessionStorage）', () => {
  const token = jwt({ username: 'PB21000000', exp: Math.floor(Date.now() / 1000) + 3600 });
  const store = (entries: Record<string, string>) => ({
    length: Object.keys(entries).length,
    key: (i: number) => Object.keys(entries)[i] ?? null,
    getItem: (k: string) => entries[k] ?? null,
  });
  const window = {
    localStorage: store({
      ACCESS_TOKEN__: JSON.stringify({ value: token, expire: Date.now() + 1000 }),
      OTHER: 'not a token',
    }),
    sessionStorage: store({ SESSION_TOKEN__: `{"value":"${token}","expire":123}` }),
  };
  const run = new Function('window', `return ${SCAN_STORAGE_SCRIPT}`) as (w: unknown) => string;
  const found = run(window).split('\n').filter(Boolean);
  assert.deepEqual(found, [token], '两个 storage 里的同一 token 应去重为一条');
});

test('页面扫描脚本：没有 token 时返回空串', () => {
  const empty = { length: 0, key: () => null, getItem: () => null };
  const run = new Function('window', `return ${SCAN_STORAGE_SCRIPT}`) as (w: unknown) => string;
  assert.equal(run({ localStorage: empty, sessionStorage: empty }), '');
});

test('token 模式必须从 JWT 载荷解出学号（否则成绩单接口会拒绝）', async () => {
  const token = jwt({ username: 'PB21000000', exp: Math.floor(Date.now() / 1000) + 3600 });
  const config = {
    auth: { mode: 'token', token },
    authSource: 'file',
    tokenExpired: false,
    server: { host: '127.0.0.1', port: 0 },
    cacheTtlMs: 0,
    totalMode: 'lifetime',
    logLevel: 'error',
    baseUrl: 'https://young.ustc.edu.cn',
    verifyPublicity: true,
  } as unknown as Parameters<typeof SessionManager>[0]['config'];
  const session = new SessionManager({ config, log: createLogger('error'), useCache: false });
  const fresh = await session.refresh();
  assert.equal(fresh.username, 'PB21000000');
  assert.equal((fresh.userInfo as Record<string, unknown>).username, 'PB21000000');
  const info = await session.userInfo();
  assert.equal(info.username, 'PB21000000');
});

test('hasSunrunCredentials：有密码、有 CAS Cookie 都算具备条件', async () => {
  const { hasSunrunCredentials } = await import('../src/sunrun/client.ts');
  const { dir, file } = tmp();
  const before = process.env.SECONDCLASS_TOKEN_FILE;
  process.env.SECONDCLASS_TOKEN_FILE = file;
  const config = (auth: Record<string, unknown>) =>
    ({ auth, baseUrl: 'https://young.ustc.edu.cn' }) as unknown as Parameters<typeof hasSunrunCredentials>[0];

  assert.equal(hasSunrunCredentials(config({ mode: 'token', token: 'x' })), false, '没有密码也没有 Cookie');
  assert.equal(
    hasSunrunCredentials(config({ mode: 'password', username: 'PB1', password: 'p' })),
    true,
    '有学号密码',
  );
  assert.equal(hasSunrunCredentials(config({ mode: 'token', token: 'x', casCookie: 'SESSION=1' })), true, '有 env Cookie');

  saveStoredToken({ token: 'abc', casCookies: { SOURCEID_TGC: 't1' } }, file);
  assert.equal(hasSunrunCredentials(config({ mode: 'token', token: 'x' })), true, '有 token.json 里的 Cookie');

  if (before === undefined) delete process.env.SECONDCLASS_TOKEN_FILE;
  else process.env.SECONDCLASS_TOKEN_FILE = before;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('token 过期时会话直接提示重新登录，不发请求', async () => {
  const config = {
    auth: { mode: 'token', token: jwt({ username: 'PB1', exp: Math.floor(Date.now() / 1000) - 60 }) },
    authSource: 'token-file',
    tokenExpired: true,
    server: { host: '127.0.0.1', port: 0 },
    cacheTtlMs: 0,
    totalMode: 'lifetime',
    logLevel: 'error',
    baseUrl: 'https://young.ustc.edu.cn',
    verifyPublicity: true,
  } as unknown as Parameters<typeof SessionManager>[0]['config'];
  const session = new SessionManager({ config, log: createLogger('error'), useCache: false });
  await assert.rejects(session.refresh(), /过期|重新登录/);
});
