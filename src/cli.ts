#!/usr/bin/env node
/**
 * 命令行入口。
 *
 *   node src/cli.ts summary [--json] [--refresh] [--demo]   打印学时视图
 *   node src/cli.ts serve [--demo]                          启动 HTTP 服务
 *   node src/cli.ts probe [--out file.json]                 抓取各接口原始响应，便于适配改版
 *   node src/cli.ts logout                                  清理本地会话缓存
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Server } from 'node:http';
import { loadConfig, ConfigError, type Config } from './config.ts';
import { createLogger, type Logger } from './logger.ts';
import { CreditService } from './service.ts';
import { formatSummaryText, formatSummaryCompact, type CreditSummary } from './model/credits.ts';
import { toApiPayload, serve } from './api/server.ts';import { LoginError, SessionManager } from './auth/index.ts';
import { YouthApiError } from './youth/client.ts';
import { createDemoService } from './demo.ts';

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
    config = loadConfig({ requireAuth: !flags.demo });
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

  if (command === 'serve') {
    const server = await serve({ config, log });
    console.log('（可用 --demo 启动无凭据的演示模式）');
    await waitForShutdown(server, log);
    return 0;
  }

  if (command === 'logout') {
    const session = new SessionManager({ config, log });
    await session.logout();
    console.log('已清理本地会话缓存。');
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
