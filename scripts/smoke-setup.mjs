/**
 * 本机配置页联调：验证「无凭据启动 → 网页填学号密码 → 保存 → 接口立刻可用」。
 *
 * 用法：node scripts/smoke-setup.mjs
 * 前置：.env 里有 YOUTH_USERNAME / YOUTH_PASSWORD（脚本会用它做一次真实登录）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const env = {};
for (const line of fs.readFileSync('.env', 'utf8').split(/\r?\n/)) {
  const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
  if (m) env[m[1]] = m[2];
}
const username = env.YOUTH_USERNAME;
const password = env.YOUTH_PASSWORD;
if (!username || !password) {
  console.log('跳过：.env 里没有 YOUTH_USERNAME / YOUTH_PASSWORD');
  process.exit(0);
}

// 用临时凭据文件，避免动到真实文件
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scp-setup-'));
const credPath = path.join(tmpDir, 'credentials.json');
process.env.SECONDCLASS_CREDENTIALS = credPath;
// 模拟「.env 没填凭据」
process.env.YOUTH_USERNAME = '';
process.env.YOUTH_PASSWORD = '';
process.env.LOG_LEVEL = 'warn';

const { loadConfig } = await import('../src/config.ts');
const { createApiServer } = await import('../src/api/server.ts');
const { createLogger } = await import('../src/logger.ts');

const config = loadConfig({ requireAuth: false });
console.log('初始 authSource:', config.authSource, '| mode:', config.auth.mode);
if (config.auth.mode !== 'none') {
  console.log('✖ 预期为 none，实际为', config.auth.mode);
  process.exit(1);
}

const setupToken = 'smoke-token-123';
const server = createApiServer({ config, log: createLogger('error'), setupToken });
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
console.log('服务已启动:', base);

// 1) 业务接口在未配置时给 409，而不是 500
const before = await fetch(`${base}/api/v1/data`);
const beforeBody = await before.json();
console.log('未配置时 /api/v1/data →', before.status, beforeBody.error?.code);
if (before.status !== 409 || beforeBody.error?.code !== 'credentials_required') {
  console.log('✖ 期望 409 credentials_required');
  process.exit(1);
}

// 2) 配置页
const page = await fetch(`${base}/setup?t=${setupToken}`);
const html = await page.text();
console.log('配置页:', page.status, '包含表单:', html.includes('登录并保存'));
if (page.status !== 200 || !html.includes('首次配置')) {
  console.log('✖ 配置页异常');
  process.exit(1);
}

// 3) 错误令牌应被拒绝
const bad = await fetch(`${base}/api/setup/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-setup-token': 'wrong' },
  body: JSON.stringify({ username, password }),
});
console.log('错误令牌 →', bad.status);
if (bad.status !== 403) {
  console.log('✖ 期望 403');
  process.exit(1);
}

// 4) 真正登录并保存
const started = Date.now();
const login = await fetch(`${base}/api/setup/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-setup-token': setupToken },
  body: JSON.stringify({ username, password }),
});
const loginBody = await login.json();
console.log(`提交凭据 → ${login.status} ok=${loginBody.ok} (${Date.now() - started}ms)`);
if (!loginBody.ok) {
  console.log('✖ 登录失败：', loginBody.message);
  process.exit(1);
}

const saved = fs.existsSync(credPath);
const mode = saved ? (fs.statSync(credPath).mode & 0o777).toString(8) : '-';
console.log('凭据文件已写入:', saved, '| 权限:', mode);

// 5) 接口立刻可用
const after = await fetch(`${base}/api/v1/data`);
const data = await after.json();
console.log('配置后 /api/v1/data →', after.status, JSON.stringify(data.totals));
const status = await (await fetch(`${base}/api/setup/status`)).json();
console.log('status:', JSON.stringify(status));

server.close();
fs.rmSync(tmpDir, { recursive: true, force: true });

const ok = after.status === 200 && data.totals && status.configured === true;
console.log(ok ? '\n✔ 本机配置流程可用' : '\n✖ 流程未通过');
process.exit(ok ? 0 : 1);
