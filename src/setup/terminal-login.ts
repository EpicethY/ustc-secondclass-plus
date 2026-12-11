/**
 * 终端里输入学号 / 密码，登录后只保存 token。
 *
 * Windows 上借 PowerShell 读取：
 * - 提示与 `*` 一律写 stderr，stdout 只留给凭据（避免提示文字混进解析）；
 * - 密码用 [Console]::ReadKey 逐字符读取并回显 `*`；
 * - 优先把凭据经 stdout 回传（不落盘）；管道不可用时退回临时文件（可写目录探测）。
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config.ts';
import { SessionManager } from '../auth/index.ts';
import type { Logger } from '../logger.ts';
import { saveStoredToken } from './token-store.ts';
import { stateDir } from './state-dir.ts';
import { readLine } from '../term.ts';

export interface TerminalLoginResult {
  username: string;
  expiresAt?: number;
  /** 保存下来的 CAS 会话 Cookie 个数（阳光跑抓取靠它） */
  casCookies?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 选一个“本进程和 PowerShell 都能写”的位置（管道不可用时用文件回传）。 */
function handoffDir(): string {
  for (const dir of [process.env.TEMP ?? '', process.env.LOCALAPPDATA ?? '', process.cwd(), stateDir()]) {
    if (!dir) continue;
    try {
      const probe = join(dir, `.scp-write-test-${process.pid}`);
      writeFileSync(probe, 'ok');
      rmSync(probe, { force: true });
      return dir;
    } catch {
      /* 换下一个 */
    }
  }
  return process.cwd();
}

/** 生成交互用 PowerShell 脚本；`emit` 决定凭据怎么回传。 */
function promptScript(emit: 'stdout' | 'file', filePath = ''): string {
  const output =
    emit === 'stdout'
      ? '[Console]::Out.WriteLine($u)\n[Console]::Out.WriteLine($p)'
      : `[IO.File]::WriteAllText('${filePath.replace(/'/g, "''")}', $u + "\`n" + $p)`;

  return `
$ErrorActionPreference = 'Stop'
function Say([string]$t) { [Console]::Error.Write($t); [Console]::Error.Flush() }
Say '学号：'
$u = [Console]::In.ReadLine()
Say '密码：'
$p = ''
try {
  while ($true) {
    $k = [Console]::ReadKey($true)
    if ($k.Key -eq 'Enter') { break }
    elseif ($k.Key -eq 'Backspace') { if ($p.Length -gt 0) { $p = $p.Substring(0, $p.Length - 1); Say "\`b \`b" } }
    elseif ($k.Key -eq 'Escape') { $p = ''; break }
    else { $p += $k.KeyChar; Say '*' }
  }
} catch {
  $p = [Console]::In.ReadLine()
}
Say "\`r\`n"
${output}
`;
}

/** 凭据是否像样（防止把提示文字当成学号）。 */
function looksLikeUsername(name: string): boolean {
  return /^[A-Za-z0-9_.-]{4,32}$/.test(name.trim());
}

/** Windows：优先 stdout 回传，失败再落盘。 */
async function promptWindows(): Promise<{ username: string; password: string }> {
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn('powershell.exe', ['-NoProfile', '-Command', promptScript('stdout')], {
        stdio: ['inherit', 'pipe', 'inherit'],
      });
      let buffer = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        buffer += chunk;
      });
      child.on('error', reject);
      child.on('exit', () => resolve(buffer));
    });
    const lines = stdout.split(/\r?\n/).filter((line) => line.length > 0);
    const first = lines[0];
    if (first !== undefined && lines.length >= 2 && looksLikeUsername(first)) {
      return { username: first.trim(), password: lines.slice(1).join('\n') };
    }
  } catch {
    /* 管道不可用：退回文件 */
  }
  return promptViaFile();
}

/** 兜底：凭据写进可写目录的临时文件，读完立刻删。 */
async function promptViaFile(): Promise<{ username: string; password: string }> {
  const tmp = join(handoffDir(), `.scp-login-${process.pid}-${Date.now()}.tmp`);
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', promptScript('file', tmp)], {
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('exit', (c) => resolve(c));
  });

  try {
    const raw = existsSync(tmp) ? readFileSync(tmp, 'utf8') : '';
    const [username = '', ...rest] = raw.split(/\r?\n/);
    if (!looksLikeUsername(username)) {
      throw new Error(`没读到学号（PowerShell 退出码 ${code ?? '?'}）`);
    }
    return { username: username.trim(), password: rest.join('\n') };
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
  }
}

/** 其它平台：尽量用 stty 关闭回显。 */
async function promptPosix(): Promise<{ username: string; password: string }> {
  const username = (await readLine('学号：')).trim();
  await new Promise<void>((resolve) => {
    const child = spawn('stty', ['-echo'], { stdio: 'inherit' });
    child.on('error', () => resolve());
    child.on('exit', () => resolve());
  });
  let password = '';
  try {
    password = (await readLine('密码：')).trim();
  } finally {
    await new Promise<void>((resolve) => {
      const child = spawn('stty', ['echo'], { stdio: 'inherit' });
      child.on('error', () => resolve());
      child.on('exit', () => resolve());
    });
    process.stdout.write('\n');
  }
  return { username, password };
}

/** 交互式登录：终端输入 → CAS → 保存 token 与 CAS 会话 Cookie（不保存密码）。 */
export async function loginWithTerminal(config: Config, log: Logger): Promise<TerminalLoginResult> {
  const { username, password } = process.platform === 'win32' ? await promptWindows() : await promptPosix();
  if (!username || !password) throw new Error('学号和密码都不能为空');

  const loginConfig: Config = {
    ...config,
    auth: { mode: 'password', username, password },
    authSource: 'env',
  };
  const manager = new SessionManager({ config: loginConfig, log, useCache: false });
  const session = await manager.refresh();
  const expiresAt = session.expiresAt;

  // 顺手把统一身份认证的会话 Cookie 存下来：阳光跑抓取靠它做 OAuth，
  // 这样只有 token、没有密码时也能算阳光跑折算。
  const casCookies = manager.httpClient.jar.toRecord('https://id.ustc.edu.cn/cas/login');
  const hasCasSession = Object.keys(casCookies).length > 0;

  saveStoredToken({
    token: session.token,
    ...(expiresAt ? { expiresAt } : {}),
    ...(session.userInfo?.username ? { username: session.userInfo.username } : { username }),
    ...(hasCasSession ? { casCookies } : {}),
    source: 'terminal',
  });

  await sleep(50);
  return {
    username: session.userInfo?.username ?? username,
    ...(expiresAt ? { expiresAt } : {}),
    ...(hasCasSession ? { casCookies: Object.keys(casCookies).length } : {}),
  };
}
