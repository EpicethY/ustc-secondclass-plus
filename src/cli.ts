#!/usr/bin/env node
/**
 * 命令行入口。
 *
 *   node src/cli.ts summary [--json] [--refresh] [--demo]   打印学时视图
 *   node src/cli.ts serve [--demo]                          启动 HTTP 服务
 *   node src/cli.ts probe [--out file.json]                 抓取各接口原始响应，便于适配改版
 *   node src/cli.ts logout                                  清理本地会话缓存
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Server } from 'node:http';
import { loadConfig, ConfigError, type Config } from './config.ts';
import { createLogger, type Logger } from './logger.ts';
import { CreditService } from './service.ts';
import { formatSummaryText, formatSummaryCompact, type CreditSummary } from './model/credits.ts';
import { toApiPayload, serve } from './api/server.ts';
import { LoginError, SessionManager } from './auth/index.ts';
import { YouthApiError } from './youth/client.ts';
import { createDemoService } from './demo.ts';
import { openBrowser } from './setup/open-browser.ts';
import { clearStoredCredentials } from './setup/credentials.ts';

interface Flags {
  json: boolean;
  data: boolean;
  refresh: boolean;
  demo: boolean;
  out?: string;
}

function parseFlags(argv: string[]): Flags {
  const flags: Flags = { json: false, data: false, refresh: false, demo: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') flags.json = true;
    else if (a === '--data') flags.data = true;
    else if (a === '--refresh' || a === '-r') flags.refresh = true;
    else if (a === '--demo') flags.demo = true;
    else if (a === '--out' || a === '-o') {
      const next = argv[++i];
      if (next) flags.out = next;
    }
  }
  return flags;
}

function printJson(summary: CreditSummary, flags: Flags): void {
  // --data：只输出领域模型（无 text/lines/compact）；--json：连同展示文本一起给
  console.log(JSON.stringify(flags.data ? summary : toApiPayload(summary), null, 2));
}

function printSummary(summary: CreditSummary): void {
  console.log(formatSummaryText(summary));
  console.log('—'.repeat(30));
  const who = [summary.student.realname, summary.student.username].filter(Boolean).join(' ');
  console.log(`学年 ${summary.academicYear}${who ? ' · ' + who : ''}`);
  if (summary.warnings.length > 0) {
    console.log('\n提示：');
    for (const w of summary.warnings) console.log('  · ' + w);
  }
}

function waitForShutdown(server: Server, log: Logger): Promise<void> {
  return new Promise((resolveShutdown) => {
    const shutdown = (signal: string) => {
      log.info(`收到 ${signal}，正在关闭…`);
      server.close(() => resolveShutdown());
      setTimeout(() => resolveShutdown(), 3000).unref();
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  });
}

async function main(): Promise<number> {
  const [, , command = 'summary', ...rest] = process.argv;
  const flags = parseFlags(rest);

  let config: Config;
  try {
    // serve / login 允许无凭据启动（走本机配置页），其余命令必须有凭据
    const needsAuth = !flags.demo && command !== 'serve' && command !== 'login';
    config = loadConfig({ requireAuth: needsAuth });
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error('✖ 配置错误：' + error.message);
      return 2;
    }
    throw error;
  }
  const log = createLogger(config.logLevel);

  // 演示模式：不连平台，用固定数据跑通 CLI / HTTP
  if (flags.demo) {
    const demo = createDemoService();
    if (command === 'serve') {
      const server = await serve({ config, log, service: demo });
      await waitForShutdown(server, log);
      return 0;
    }
    const summary = await demo.getSummary();
    if (flags.json || flags.data) printJson(summary, flags);
    else printSummary(summary);
    return 0;
  }

  // 首次配置：起一个临时服务 + 打开浏览器，填完即退出
  if (command === 'login') {
    const setupToken = randomBytes(18).toString('base64url');
    let settle: (username: string) => void = () => {};
    const configured = new Promise<string>((resolve) => {
      settle = resolve;
    });
    const server = await serve({ config, log, setupToken, onConfigured: (u) => settle(u) });
    const { port } = config.server;
    const setupUrl = `http://127.0.0.1:${port}/setup?t=${setupToken}`;
    console.log('\n请在打开的页面里填写学号与密码（仅本机可访问）：');
    console.log(`  ${setupUrl}`);
    console.log('如果浏览器没有自动打开，手动复制上面链接到浏览器即可。\n');
    if (!openBrowser(setupUrl)) console.log('（未能自动打开浏览器，请手动访问上面的地址）');

    const result = await Promise.race([
      configured,
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 180_000).unref?.()),
    ]);
    server.close();
    if (result === 'timeout') {
      console.error('✖ 等待超时（180 秒），未保存任何凭据。');
      return 1;
    }
    console.log(`✔ 已保存 ${result} 的凭据，之后直接 npm run summary 即可。`);
    return 0;
  }

  if (command === 'serve') {
    const setupToken = config.authSource === 'none' ? randomBytes(18).toString('base64url') : undefined;
    const server = await serve({
      config,
      log,
      ...(setupToken ? { setupToken } : {}),
    });
    if (setupToken) {
      const setupUrl = `http://127.0.0.1:${config.server.port}/setup?t=${setupToken}`;
      console.log('\n还没有凭据：请在打开的页面里填写一次学号密码（也可以直接访问下面的地址）。');
      console.log(`  ${setupUrl}\n`);
      openBrowser(setupUrl);
    }
    await waitForShutdown(server, log);
    return 0;
  }

  if (command === 'logout') {
    const session = new SessionManager({ config, log });
    await session.logout();
    const cleared = clearStoredCredentials();
    console.log(cleared ? '已清理本地会话缓存与本机凭据。' : '已清理本地会话缓存。');
    return 0;
  }

  const service = new CreditService({ config, log });

  if (command === 'probe') {
    try {
      const raw = await service.probe();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const out = resolve(flags.out ?? `.secondclass/probe-${stamp}.json`);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify(raw, null, 2), 'utf8');
      console.log(`原始响应已保存：${out}`);
      for (const [key, value] of Object.entries(raw)) {
        const failed = value && typeof value === 'object' && '__error' in (value as object);
        console.log(`  ${key}: ${failed ? '✖ ' + String((value as { __error: unknown }).__error) : '✔ 有响应'}`);
      }
      return 0;
    } catch (error) {
      return reportError(error);
    }
  }

  try {
    const summary = await service.getSummary({ refresh: flags.refresh });
    if (flags.json || flags.data) {
      printJson(summary, flags);
    } else {
      printSummary(summary);
      if (process.env.SECONDCLASS_COMPACT === '1') console.log('\n' + formatSummaryCompact(summary));
    }
    return 0;
  } catch (error) {
    return reportError(error);
  }
}

function reportError(error: unknown): number {
  if (error instanceof LoginError) {
    console.error('✖ 登录失败：' + error.message);
    if (error.detail) console.error(error.detail);
    return 3;
  }
  if (error instanceof YouthApiError) {
    console.error('✖ 平台接口报错：' + error.message);
    return 4;
  }
  console.error('✖ ' + (error instanceof Error ? error.message : String(error)));
  return 1;
}

main()
  .then((code) => {
    if (code >= 0) process.exitCode = code;
  })
  .catch((error) => {
    console.error('✖ 未捕获错误：' + (error instanceof Error ? error.stack : String(error)));
    process.exitCode = 1;
  });
