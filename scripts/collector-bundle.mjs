/**
 * 把 tsc 输出的多个 ESM 文件拼成一个可直接注入 WebView 的 IIFE。
 *
 * 为什么不引入打包器：本项目模块图固定、无循环依赖、无动态 import，
 * 拼接比多一个二进制依赖更省事；拼完由 test/collector.test.ts 与联调脚本验证。
 */
import fs from 'node:fs';
import path from 'node:path';

// 允许覆盖输入/输出，供 check-collector.mjs 在临时目录里重建后比对
const BUILD_DIR = process.env.COLLECTOR_SRC ?? '.build/collector';
const OUT_FILE = process.env.COLLECTOR_OUT ?? 'dist/young-collector.js';

// 依赖顺序：被依赖的在前（拓扑序，人工维护；改了 import 要同步这里）
const ORDER = [
  'youth/endpoints.js',
  'model/credits.js',
  'core/classify.js',
  'collector/index.js',
];

const stripImports = (code) =>
  code
    .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^export\s*\{[\s\S]*?\}\s*from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^import\s+['"][^'"]+['"];?\s*$/gm, '');

const stripExports = (code) =>
  code
    .replace(/^export\s+default\s+[^;]+;?\s*$/gm, '')
    .replace(/^export\s*\{[^}]*\};?\s*$/gm, '')
    .replace(/^export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm, '');

const parts = [];
for (const rel of ORDER) {
  const file = path.join(BUILD_DIR, rel);
  if (!fs.existsSync(file)) {
    console.error(`缺少构建产物：${file}（先跑 tsc -p tsconfig.collector.json）`);
    process.exit(1);
  }
  const raw = fs.readFileSync(file, 'utf8');
  const code = stripExports(stripImports(raw))
    .split('\n')
    .filter((line) => line.trim() !== '"use strict";' && line.trim() !== "'use strict';")
    .join('\n')
    .trim();
  parts.push(`/* ---- ${rel} ---- */\n${code}`);
}

const banner = `/*! SecondClass+ WebView collector v0.1.0
 *  注入已登录的青春科大页面后使用：
 *    await window.SecondClassPlus.collectJson()
 *  不含密码逻辑：身份来自页面 token 的 JWT 载荷。
 *  MIT License
 */`;

const bundle = `${banner}
(function () {
'use strict';
${parts.join('\n\n')}
})();
`;

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(OUT_FILE, bundle, 'utf8');
const kb = (Buffer.byteLength(bundle) / 1024).toFixed(1);
console.log(`已生成 ${OUT_FILE}（${kb} KB）`);
