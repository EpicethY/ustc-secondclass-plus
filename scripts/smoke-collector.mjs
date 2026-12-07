/**
 * 注入脚本联调：在 Node 里模拟 WebView 环境跑一遍 dist/young-collector.js。
 *
 * 用法：node scripts/smoke-collector.mjs
 * 前置：.secondclass/session.json 里有一份有效 token（即本地跑过 npm run summary）
 */
import fs from 'node:fs';

const bundlePath = 'dist/young-collector.js';
if (!fs.existsSync(bundlePath)) {
  console.error('缺少 dist/young-collector.js，先跑 npm run build:collector');
  process.exit(1);
}

const sessionPath = '.secondclass/session.json';
if (!fs.existsSync(sessionPath)) {
  console.log('跳过：没有 .secondclass/session.json（先跑一次 npm run summary）');
  process.exit(0);
}
const session = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));

// 模拟页面的 localStorage：把 token 放进一个看起来像平台缓存的键
const store = new Map([
  ['ACCESS_TOKEN__', session.token],
  ['USERNAME__', session.userInfo?.username ?? ''],
]);
const fakeStorage = {
  get length() {
    return store.size;
  },
  key: (i) => [...store.keys()][i] ?? null,
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => void store.set(k, v),
  removeItem: (k) => void store.delete(k),
};

globalThis.window = { localStorage: fakeStorage, location: { href: 'https://young.ustc.edu.cn/login/sc-wisdom-group-learning/' } };

const code = fs.readFileSync(bundlePath, 'utf8');
new Function(code)();

const api = globalThis.window.SecondClassPlus;
if (!api) {
  console.error('✖ 注入后没有 window.SecondClassPlus');
  process.exit(1);
}
console.log('已注入 window.SecondClassPlus，版本', api.version);

const found = api.findTokenFromStorage();
console.log('token 发现:', found?.token ? `✔ 学号 ${found.username}` : '✖ 未找到');

const result = await api.collect();
console.log('\ncollect() 结果:');
if (!result.ok) {
  console.log('  ok=false needLogin=' + result.needLogin + ' reason=' + result.reason);
  process.exit(1);
}
console.log('  totals:', JSON.stringify(result.totals));
console.log('  warnings:', JSON.stringify(result.warnings));
console.log('  文本:');
for (const line of result.text.split('\n')) console.log('    ' + line);

const json = await api.collectJson();
console.log('\ncollectJson() 长度:', json.length, '| 可解析:', Boolean(JSON.parse(json).ok));
