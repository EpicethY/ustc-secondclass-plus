import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CookieJar } from '../src/http/cookie-jar.ts';

test('toRecord：导出某域名下会带上的 Cookie', () => {
  const jar = new CookieJar();
  jar.store(['SESSION=abc; Path=/', 'SOURCEID_TGC=tgc-1; Path=/'], 'https://id.ustc.edu.cn/cas/login');
  jar.store(['OTHER=x; Path=/'], 'https://young.ustc.edu.cn/');

  const cas = jar.toRecord('https://id.ustc.edu.cn/cas/login');
  assert.deepEqual(cas, { SESSION: 'abc', SOURCEID_TGC: 'tgc-1' });

  const other = jar.toRecord('https://young.ustc.edu.cn/');
  assert.deepEqual(other, { OTHER: 'x' });
});

test('toRecord：没有 Cookie 时返回空对象', () => {
  assert.deepEqual(new CookieJar().toRecord('https://id.ustc.edu.cn/cas/login'), {});
});

test('toRecord：不会导出不匹配域名的 Cookie', () => {
  const jar = new CookieJar();
  jar.store(['SESSION=abc; Path=/'], 'https://id.ustc.edu.cn/cas/login');
  assert.deepEqual(jar.toRecord('https://example.com/'), {});
});
