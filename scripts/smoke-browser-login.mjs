/**
 * 浏览器取 token 的联调测试（不需要真实登录）：
 * 起一个本地页面，页内往 localStorage 写一个假 JWT，
 * 验证「启动浏览器 → 连 CDP → 识别域名 → 读出 token → 清理」整条链路。
 *
 * 用法：node scripts/smoke-browser-login.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const b64 = (obj) =>
  Buffer.from(JSON.stringify(obj), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const exp = Math.floor(Date.now() / 1000) + 3600;
const fakeToken = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ username: 'PB21000000', exp })}.sig`;

const html = `<!doctype html><meta charset="utf-8"><title>fake cas</title>
<script>
  // 模拟平台 storage 包装层：值不是裸 JWT，而是 {"value":"eyJ…","expire":…}
  localStorage.setItem('ACCESS_TOKEN__', JSON.stringify({ value: ${JSON.stringify(fakeToken)}, expire: Date.now() + 604800000 }));
  sessionStorage.setItem('SESSION_TOKEN__', JSON.stringify({ value: ${JSON.stringify(fakeToken)}, expire: Date.now() + 604800000 }));
</script>
<h1>模拟登录页</h1>`;

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
console.log('测试页面:', base);

const { createLogger } = await import('../src/logger.ts');
const { loginWithBrowser } = await import('../src/setup/browser-login.ts');

let result;
const started = Date.now();
try {
  result = await loginWithBrowser({
    casBase: base,
    baseUrl: base,
    expectHosts: ['127.0.0.1'],
    headless: true,
    log: createLogger('debug'),
    timeoutMs: 20000,
    timeoutMs: 60_000,
  });
} catch (error) {
  console.error('✖ 失败:', error?.message);
  server.close();
  process.exit(1);
}
server.close();

console.log(`耗时 ${((Date.now() - started) / 1000).toFixed(1)}s`);
console.log('拿到 token:', result.token === fakeToken ? '✔ 与页面写入的一致' : '✖ 不一致');
console.log('解析学号:', result.username ?? '(无)');
console.log('过期时间:', result.expiresAt ? new Date(result.expiresAt).toISOString() : '(无)');
console.log('浏览器:', path.basename(result.browser));

const ok = result.token === fakeToken && result.username === 'PB21000000';
console.log(ok ? '\n✔ 浏览器取 token 链路可用' : '\n✖ 校验失败');
process.exit(ok ? 0 : 1);
