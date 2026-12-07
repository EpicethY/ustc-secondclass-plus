/**
 * 注入脚本单测（不联网）：
 *  - 能否从 localStorage 里认出平台 JWT 并解出学号
 *  - 没有 token 时是否返回 needLogin 而不是抛错
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTokenClaims } from '../src/core/classify.ts';

/** 造一个形如平台 token 的 JWT（只用于解析，签名随便填）。 */
function makeJwt(payload: Record<string, unknown>): string {
  const b64 = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj), 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.sig`;
}

function fakeStorage(entries: Record<string, string>) {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

async function loadCollector(storage: unknown) {
  const g = globalThis as Record<string, unknown>;
  g.window = { localStorage: storage, location: { href: 'https://young.ustc.edu.cn/login/sc-wisdom-group-learning/' } };
  // 每次都重新 import 会命中模块缓存，这里直接用 query 绕开
  const mod = await import(`../src/collector/index.ts?t=${Math.random()}`);
  return mod as typeof import('../src/collector/index.ts');
}

test('parseTokenClaims 解析学号与过期时间', () => {
  const token = makeJwt({ username: 'PB21000000', exp: 1800000000 });
  assert.deepEqual(parseTokenClaims(token), { username: 'PB21000000', exp: 1800000000 });
  assert.equal(parseTokenClaims('not-a-jwt'), undefined);
  assert.equal(parseTokenClaims('a.b.c'), undefined);
});

test('从 localStorage 找到未过期的平台 token', async () => {
  const future = Math.floor(Date.now() / 1000) + 3600;
  const token = makeJwt({ username: 'PB21000000', exp: future });
  const mod = await loadCollector(fakeStorage({ ACCESS_TOKEN__: token, USERNAME__: 'PB21000000' }));
  const found = mod.findTokenFromStorage();
  assert.equal(found?.token, token);
  assert.equal(found?.username, 'PB21000000');
});

test('过期 token 不会被采用', async () => {
  const past = Math.floor(Date.now() / 1000) - 60;
  const token = makeJwt({ username: 'PB21000000', exp: past });
  const mod = await loadCollector(fakeStorage({ ACCESS_TOKEN__: token }));
  assert.equal(mod.findTokenFromStorage(), undefined);
});

test('没有 token 时 collect 返回 needLogin，不抛错也不发请求', async () => {
  const mod = await loadCollector(fakeStorage({}));
  const result = await mod.collect();
  assert.equal(result.ok, false);
  assert.equal(result.needLogin, true);
  assert.ok(result.loginUrl.includes('/login/sc-wisdom-group-learning/'));
});

test('注入后全局挂上了 SecondClassPlus', async () => {
  await loadCollector(fakeStorage({}));
  const g = globalThis as Record<string, any>;
  assert.equal(typeof g.window.SecondClassPlus?.collect, 'function');
  assert.equal(typeof g.window.SecondClassPlus?.collectJson, 'function');
});
