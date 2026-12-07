/**
 * 校验入库的 dist/young-collector.js 与源码是否一致。
 *
 * 背景：注入脚本是**入库产物**，改了 src/collector、src/core 等文件后忘记重新构建，
 * 仓库里的脚本就会悄悄落后一个版本（CI 会抓，但本地发现得更早更省事）。
 *
 * 做法：把 TS 编译到临时目录 → 拼接到临时文件 → 与入库文件逐字节比较，
 * 全程不碰 dist/，工作区保持干净。
 *
 * 用法：npm run check:collector
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const OUT_FILE = path.join(ROOT, 'dist', 'young-collector.js');
const TSC_BIN = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

if (!fs.existsSync(OUT_FILE)) {
  console.error('✖ 找不到 dist/young-collector.js');
  console.error('  运行 npm run build:collector 生成后提交');
  process.exit(1);
}
if (!fs.existsSync(TSC_BIN)) {
  console.error('✖ 没有安装依赖（找不到 typescript）');
  console.error('  先运行 npm ci，再执行 npm run check:collector');
  process.exit(1);
}

const committed = fs.readFileSync(OUT_FILE);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scp-check-collector-'));
const jsOut = path.join(tmp, 'js');
const bundleOut = path.join(tmp, 'young-collector.js');

try {
  execFileSync(process.execPath, [TSC_BIN, '-p', 'tsconfig.collector.json', '--outDir', jsOut], {
    cwd: ROOT,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'collector-bundle.mjs')], {
    cwd: ROOT,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, COLLECTOR_SRC: jsOut, COLLECTOR_OUT: bundleOut },
  });

  const built = fs.readFileSync(bundleOut);
  if (Buffer.compare(committed, built) === 0) {
    const kb = (committed.length / 1024).toFixed(1);
    console.log(`✔ dist/young-collector.js 与源码一致（${kb} KB）`);
    process.exit(0);
  }

  console.error('✖ 注入脚本产物已过期：dist/young-collector.js 与源码不一致');
  console.error(`  入库: ${committed.length} 字节  |  当前源码构建: ${built.length} 字节`);
  console.error('  修复：npm run build:collector，然后把 dist/young-collector.js 一起提交');
  process.exit(1);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
