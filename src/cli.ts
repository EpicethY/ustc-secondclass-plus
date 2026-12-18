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
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Server } from 'node:http';
import { loadConfig, ConfigError, type Config } from './config.ts';
import { createLogger, type Logger } from './logger.ts';
import { displayWidth, readLine } from './term.ts';
import { CreditService } from './service.ts';
import { formatSummaryText, formatSummaryCompact, type CreditSummary } from './model/credits.ts';
import { toApiPayload, serve, VERSION } from './api/server.ts';
import { LoginError, SessionManager } from './auth/index.ts';
import { YouthApiError } from './youth/client.ts';
import { createDemoService } from './demo.ts';
import { openBrowser } from './setup/open-browser.ts';
import { clearStoredCredentials } from './setup/credentials.ts';
import { clearStoredToken, saveStoredToken } from './setup/token-store.ts';
import { ensureStateDir } from './setup/state-dir.ts';
import { BrowserLoginError, loginWithBrowser } from './setup/browser-login.ts';
import { loginWithTerminal } from './setup/terminal-login.ts';
import { convertSunrun, formatSunrunExtra, parseSunrunRecords } from './sunrun/convert.ts';
import { exchangeSunrunCode, fetchSunrun, hasSunrunCredentials, SunrunError, SUNRUN_AUTHORIZE_URL } from './sunrun/client.ts';

interface Flags {
  json: boolean;
  data: boolean;
  refresh: boolean;
  demo: boolean;
  /** login 的兜底模式：用本机表单存学号密码 */
  password: boolean;
  /** login 的浏览器模式（临时配置 + CDP 读 token） */
  browser: boolean;
  /** sunrun 命令读取的跑步记录文件 */
  runs?: string;
  /** summary 临时挂上的阳光跑记录文件 */
  sunrun?: string;
  out?: string;
}

function parseFlags(argv: string[]): Flags {
  const flags: Flags = { json: false, data: false, refresh: false, demo: false, password: false, browser: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') flags.json = true;
    else if (a === '--data') flags.data = true;
    else if (a === '--refresh' || a === '-r') flags.refresh = true;
    else if (a === '--demo') flags.demo = true;
    else if (a === '--password' || a === '-p') flags.password = true;
    else if (a === '--browser' || a === '-b') flags.browser = true;
    else if (a === '--runs') {
      const next = argv[++i];
      if (next) flags.runs = next;
    } else if (a === '--sunrun') {
      const next = argv[++i];
      if (next) flags.sunrun = next;
    } else if (a === '--out' || a === '-o') {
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

export function printSummary(summary: CreditSummary): void {
  console.log(formatSummaryText(summary));
  console.log('—'.repeat(30));
  const who = [summary.student.realname, summary.student.username].filter(Boolean).join(' ');
  console.log(`学年 ${summary.academicYear}${who ? ' · ' + who : ''}`);
  if (summary.warnings.length > 0) {
    console.log('\n提示：');
    for (const w of summary.warnings) {
      const [head, ...rest] = w.split('\n');
      console.log('  · ' + head);
      // 项目清单按「缩进 + - 项目名」逐行输出，不再挤成一行
      for (const line of rest) console.log(line);
    }
  }
  // 输出结束留一行空行，便于粘回终端时和后续命令分开
  console.log('');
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
  // 用户目录下的状态目录：第一次运行就建好，避免“跑完没目录”的困惑
  ensureStateDir();

  const hasArgs = process.argv.length > 2;
  const wantMenu = process.stdin.isTTY || process.env.SECONDCLASS_MENU === '1';
  if (!hasArgs && wantMenu) {
    // 双击 exe 打开：进交互菜单，窗口不会一闪而过
    return interactiveMenu();
  }
  if (!hasArgs) {
    printUsage();
    return 0;
  }

  const [, , command = 'summary', ...rest] = process.argv;
  return runCommand(command, parseFlags(rest));
}

function printUsage(): void {
  console.log(`SecondClass+ ${VERSION}

用法：secondclass-plus <命令> [选项]

  summary     查看学时（默认命令）
  login       浏览器登录，取回 token
  serve       启动本地 HTTP 服务（默认 http://127.0.0.1:48231）
  sunrun      阳光跑折算体学时
  probe       抓取接口原始响应，便于排查
  logout      清理本地登录态

选项：--json / --data / --refresh / --demo / --password / --runs <file> / --out <file>

不带参数运行会进入交互菜单（双击 exe 即可）。`);
}

/** 双击 exe 时的交互菜单。 */
async function interactiveMenu(): Promise<number> {
  const choices: Record<string, { label: string; command: string; flags?: string[] }> = {
    '1': { label: '查看学时', command: 'summary' },
    '2': { label: '启动本地服务（Ctrl+C 停止）', command: 'serve' },
    '3': { label: '登录（浏览器）', command: 'login' },
    '4': { label: '阳光跑折算', command: 'sunrun' },
    '5': { label: '抓取接口原始响应（排查用）', command: 'probe' },
  };

  // 不用 node:readline：Bun 在 Windows 控制台会 setRawMode EPERM
  for (;;) {
    console.log(`\nSecondClass+ ${VERSION}`);
    for (const [key, item] of Object.entries(choices)) console.log(`  ${key}) ${item.label}`);
    console.log('  q) 退出');
    const answer = (await readLine('\n请选择：')).trim().toLowerCase();

    if (answer === 'q' || answer === 'quit') return 0;
    const choice = choices[answer];
    if (!choice) {
      console.log('没有这个选项，请输入 1-5 或 q。');
      continue;
    }

    try {
      await runCommand(choice.command, parseFlags(choice.flags ?? []));
    } catch (error) {
      reportError(error);
    }
    await readLine('\n按回车回到菜单…');
  }
}

/** 供最小入口（src/quick.ts）复用：只跑 login / summary。 */
export async function runQuick(command: 'login' | 'summary'): Promise<number> {
  return runCommand(command, parseFlags([]));
}

/** 最小入口的终端登录：终端里输入学号密码（隐藏回显），只保存 token。 */
export async function runQuickTerminalLogin(): Promise<number> {
  const config = loadConfig({ requireAuth: false });
  return runTerminalLogin(config, createLogger(config.logLevel));
}

/**
 * 双击 exe 的自动流程（前端不需要任何菜单）：
 *   1) 直接尝试拉取「学时 + 阳光跑」；
 *   2) 任一项不成功（没登录 / token 过期 / 阳光跑登录态失效）→ 终端里输一次学号密码；
 *   3) 打印学时。
 *
 * 返回退出码；是否暂停等按键由调用方决定。
 */
export async function runQuickAutoSummary(): Promise<number> {
  const fetchOnce = async (refresh: boolean) => {
    const config = loadConfig({ requireAuth: false });
    const log = createLogger(config.logLevel);
    const summary = await new CreditService({ config, log }).getSummary({ refresh });
    return { config, summary };
  };

  const progress = startProgress('正在获取学时与阳光跑数据（首次较慢，约 10–30 秒）…');
  let config = loadConfig({ requireAuth: false });
  let summary: CreditSummary | undefined;
  let failure = '';
  try {
    const r = await fetchOnce(false);
    config = r.config;
    summary = r.summary;
  } catch (error) {
    failure = (error as Error).message;
  }

  // 阳光跑没登录态、或抓取时报了「登录态失效」，都算需要登录
  const sunrunNeedsLogin = (s: CreditSummary): boolean => {
    if (!config.sunrunAuto || config.sunrunRunsFile) return false;
    if (!hasSunrunCredentials(config)) return true;
    return s.warnings.some((w) => w.startsWith('阳光跑自动抓取失败'));
  };

  if (!summary || sunrunNeedsLogin(summary)) {
    progress.done();
    console.log(failure ? `· 这次没拉到数据：${failure}` : '· 阳光跑还缺登录态，或者有效期已过。');
    console.log('需要先登录一次（学号密码只用于登录，不会保存）。\n');
    try {
      const result = await loginWithTerminal(config, createLogger(config.logLevel));
      console.log(`✔ 登录成功（${result.username}）`);
      if (!result.casCookies) console.log('· 没存到 CAS 会话，阳光跑折算这次可能仍然缺失。');
    } catch (error) {
      console.error('✖ 登录失败：' + (error as Error).message);
      return 1;
    }
    try {
      const r = await fetchOnce(true);
      config = r.config;
      summary = r.summary;
    } catch (error) {
      console.error('✖ 获取学时失败：' + (error as Error).message);
      return 1;
    }
  } else {
    progress.done();
  }

  printSummary(summary);
  return 0;
}

/** 终端登录（默认的 login 方式）。 */
async function runTerminalLogin(config: Config, log: Logger): Promise<number> {
  try {
    console.log('请在终端里输入学号与密码（只用于登录一次，不会保存）。\n');
    const result = await loginWithTerminal(config, log);
    const left = result.expiresAt ? Math.max(0, Math.round((result.expiresAt - Date.now()) / 86400000)) : undefined;
    console.log(
      `\n✔ 登录成功（${result.username}）` +
        (left === undefined ? '' : `，token 约 ${left} 天后过期`) +
        '。之后直接运行 summary 即可。',
    );
    if (result.casCookies) {
      console.log('✔ 阳光跑登录态已准备好（体学时折算会自动带上）');
    } else {
      console.log('· 没存到 CAS 会话，阳光跑折算可能算不出来（重登一次或改用 --password）');
    }
    return 0;
  } catch (error) {
    console.error('✖ 登录失败：' + (error as Error).message);
    return 1;
  }
}

/** 最小入口的密码兜底：本机表单登录（浏览器方式不可用时）。 */
export async function runQuickPasswordLogin(): Promise<number> {
  return runCommand('login', { ...parseFlags([]), password: true });
}

async function runCommand(command: string, flags: Flags): Promise<number> {
  let config: Config;
  try {
    // serve / login / sunrun 允许无凭据运行（sunrun 只是本地换算）
    const needsAuth = !flags.demo && command !== 'serve' && command !== 'login' && command !== 'sunrun';
    config = loadConfig({ requireAuth: needsAuth });
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error('✖ 配置错误：' + error.message);
      return 2;
    }
    throw error;
  }
  const log = createLogger(config.logLevel);

  // 阳光跑换算：有 --runs 读文件，否则自动抓取（需要学号密码）
  if (command === 'sunrun') {
    const file = flags.runs ?? config.sunrunRunsFile;
    try {
      let runs;
      let note = '';
      if (file) {
        runs = parseSunrunRecords(JSON.parse(readFileSync(file, 'utf8')) as unknown);
        note = `数据来自 ${file}`;
      } else {
        const snapshot = await fetchSunrun(config, log);
        runs = snapshot.runs;
        note = `${snapshot.taskName ?? '阳光跑任务'}（${snapshot.startDate ?? '?'} → ${
          snapshot.endDate ?? '?'
        }），总里程 ${snapshot.totalDistanceKm} km`;
      }
      const c = convertSunrun(runs);
      console.log(note);
      console.log(`阳光跑：有效 ${c.totalRuns} 次，其中第 ${c.freeRuns + 1} 次起计入 ${c.countedRuns} 次`);
      console.log(`计入里程：${c.countedKm} km（每 ${c.kmPerHour} km 记 1 学时）`);
      console.log(`折算：${c.hours} 学时，余 ${c.remainderKm} km（再跑 ${c.kmToNextHour} km 可多 1 学时）`);
      const text = formatSunrunExtra(c);
      console.log(text ? `\n展示片段：| ${text}` : '\n尚未达到计入学时的次数，暂无折算');
      return 0;
    } catch (error) {
      console.error('✖ 阳光跑获取失败：' + (error as Error).message);
      if (error instanceof SunrunError && ['oauth', 'token', 'expired', 'credentials'].includes(error.stage)) {
        console.error('  → 阳光跑登录态很短（通常几小时到一天），重新跑一次 npm run login 即可');
      }
      console.error('  也可以先用 --runs <file> 从本地记录换算');
      return 1;
    }
  }

  if (flags.sunrun) {
    config = { ...config, sunrunRunsFile: flags.sunrun };
  }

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

  // 登录：默认用本机浏览器打开学校登录页取 token；--password 退回本机表单
  if (command === 'login') {
    // 默认：终端里输入学号密码（隐藏回显），登录后只保存 token
    if (!flags.password && !flags.browser) return runTerminalLogin(config, log);
    if (flags.password) return runPasswordLogin(config, log);

    try {
      console.log('正在启动本机浏览器（临时配置，不影响你日常浏览器的登录状态）…');
      const result = await loginWithBrowser({
        baseUrl: config.baseUrl,
        log,
        onReady: ({ browser }) => {
          const name = browser.split(/[\\/]/).pop() ?? '浏览器';
          console.log(`\n已用 ${name} 打开学校统一身份认证页（临时配置，不影响你日常浏览器的登录状态）。`);
          console.log('请在那个窗口里完成登录（含可能的二次验证），本命令会自动取回 token 并关闭窗口。');
          console.log('（若窗口没有出现，请检查是否被安全软件拦截）\n');
        },
        onWait: (seconds) => {
          console.log(`  …仍在等待登录（已 ${seconds} 秒），登录成功后会立刻保存，无需手动操作`);
        },
        ...(config.sunrunAuto ? { sunrunAuthorizeUrl: SUNRUN_AUTHORIZE_URL } : {}),
      });
      saveStoredToken({
        token: result.token,
        ...(result.expiresAt === undefined ? {} : { expiresAt: result.expiresAt }),
        ...(result.username ? { username: result.username } : {}),
        ...(result.casCookies ? { casCookies: result.casCookies } : {}),
        source: 'browser',
      });
      const left = result.expiresAt ? Math.max(0, Math.round((result.expiresAt - Date.now()) / 86400000)) : undefined;
      console.log(
        `✔ 已保存 token（${result.username ?? '未知用户'}）` +
          (left === undefined ? '' : `，约 ${left} 天后过期`) +
          '。之后直接 npm run summary 即可。',
      );

      // 阳光跑：趁浏览器里的 CAS 会话还有效，把授权码换成 SPE-TOKEN 缓存起来
      if (result.sunrunCode) {
        try {
          await exchangeSunrunCode(result.sunrunCode, log);
          console.log('✔ 阳光跑登录态已准备好（体学时折算会自动带上）');
        } catch (error) {
          console.log(`· 阳光跑授权未完成（不影响主流程）：${(error as Error).message}`);
        }
      } else if (config.sunrunAuto) {
        console.log(
          '· 没能顺带拿到阳光跑授权（不影响主流程）。可用 npm run login -- --password，或设 LOG_LEVEL=debug 重跑看停在哪一步',
        );
      }
      return 0;
    } catch (error) {
      if (error instanceof BrowserLoginError) {
        console.error('✖ ' + error.message);
        // 浏览器方式不可用（Bun 编译产物在 Windows 上偶发拉不起 Chromium）时，
        // 自动退回本机表单登录，保证还能把学时用起来。
        const fallbackable = ['cdp-unavailable', 'browser-exited', 'profile-dir'].includes(error.stage);
        if (fallbackable) {
          console.error('\n浏览器方式不可用，改用本机表单登录（密码只填在本机页面里）。\n');
          return runPasswordLogin(config, log);
        }
        console.error('可以改用：npm run login -- --password（在网页里填学号密码，会存到本机）');
        return 1;
      }
      throw error;
    }
  }

  if (command === 'serve') {
    const needsLogin = config.auth.mode === 'none' || config.tokenExpired === true;
    const setupToken = needsLogin ? randomBytes(18).toString('base64url') : undefined;
    const server = await serve({
      config,
      log,
      ...(setupToken ? { setupToken } : {}),
    });
    if (setupToken) {
      console.log(
        config.tokenExpired
          ? '\ntoken 已过期（有效期约 7 天），请运行：npm run login'
          : '\n还没有登录凭据，请运行：npm run login',
      );
      console.log('（不会自动打开浏览器；需要时再登录即可）\n');
    }
    await waitForShutdown(server, log);
    return 0;
  }

  if (command === 'logout') {
    const session = new SessionManager({ config, log });
    await session.logout();
    const clearedCreds = clearStoredCredentials();
    const clearedToken = clearStoredToken();
    console.log(
      clearedCreds || clearedToken
        ? '已清理本地会话缓存、token 与本机凭据。'
        : '已清理本地会话缓存。',
    );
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

  const progress = startProgress('正在获取学时（首次较慢，约 10–30 秒；之后有缓存）…');
  try {
    const summary = await service.getSummary({ refresh: flags.refresh });
    progress.done();
    if (flags.json || flags.data) {
      printJson(summary, flags);
    } else {
      printSummary(summary);
      if (process.env.SECONDCLASS_COMPACT === '1') console.log('\n' + formatSummaryCompact(summary));
    }
    return 0;
  } catch (error) {
    progress.done();
    return reportError(error);
  }
}

/** 兜底模式：本机表单（保存学号密码，可自动续期；无 Chromium 时用）。 */
async function runPasswordLogin(config: Config, log: Logger): Promise<number> {
  const setupToken = randomBytes(18).toString('base64url');
  let settle: (username: string) => void = () => {};
  const configured = new Promise<string>((resolve) => {
    settle = resolve;
  });
  const server = await serve({ config, log, setupToken, onConfigured: (u) => settle(u) });
  const setupUrl = `http://127.0.0.1:${config.server.port}/setup?t=${setupToken}`;
  console.log('\n请在打开的页面里填写学号与密码（仅本机可访问）：');
  console.log(`  ${setupUrl}`);
  console.log('如果浏览器没有自动打开，手动复制上面链接到浏览器即可。\n');
  if (!openBrowser(setupUrl)) console.log('（未能自动打开浏览器，请手动访问上面的地址）');

  const result = await Promise.race([
    configured,
    new Promise<'timeout'>((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), 180_000);
      timer.unref?.();
    }),
  ]);
  server.close();
  if (result === 'timeout') {
    console.error('✖ 等待超时（180 秒），未保存任何凭据。');
    return 1;
  }
  console.log(`✔ 已保存 ${result} 的凭据，之后直接 npm run summary 即可。`);
  return 0;
}

/** 取数期间的进度提示（写 stderr，不污染 stdout 里的数据）。 */
function startProgress(message: string): { done: () => void } {
  const tty = Boolean(process.stderr.isTTY);
  const startedAt = Date.now();
  if (!tty) {
    process.stderr.write(`${message}\n`);
    return { done: () => {} };
  }

  let widest = 0;
  const render = (text: string) => {
    const width = displayWidth(text);
    widest = Math.max(widest, width);
    process.stderr.write(`\r${text}${' '.repeat(Math.max(0, widest - width))}`);
  };

  render(`${message} `);
  const timer = setInterval(() => {
    const seconds = Math.round((Date.now() - startedAt) / 1000);
    render(`${message} 已等待 ${seconds}s `);
  }, 1000);
  timer.unref?.();

  return {
    done: () => {
      clearInterval(timer);
      // 按显示宽度清整行（\x1b[2K 不一定所有终端都开），随后换行，避免正文接在进度行后面
      process.stderr.write(`\r${' '.repeat(widest + 1)}\r\n`);
    },
  };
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

// 只在直接运行时执行；被 import（如单测）时保持安静
const isDirectRun = (import.meta as { main?: boolean }).main ?? Boolean(process.argv[1]?.match(/cli\.(ts|js)$/));

if (isDirectRun) {
  main()
    .then((code) => {
      if (code >= 0) process.exitCode = code;
    })
    .catch((error) => {
      console.error('✖ 未捕获错误：' + (error instanceof Error ? error.stack : String(error)));
      process.exitCode = 1;
    });
}
