/**
 * 本机状态文件的位置。
 *
 * 默认 `~/.secondclass`；某些机器上用户目录被“受控文件夹访问/组策略”拦住（mkdir EPERM），
 * 所以按顺序回退：
 *   1. `$SECONDCLASS_HOME`（显式指定，最高优先级）
 *   2. `~/.secondclass`
 *   3. `%LOCALAPPDATA%/SecondClass+`
 *   4. 当前目录下的 `.secondclass`
 *
 * 兼容旧版本：如果当前目录还有 `.secondclass/xxx` 且目标位置没有，会自动复制过去。
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** 旧版本（0.2.x 及以前）用的相对目录 */
const LEGACY_DIR = '.secondclass';

let resolvedDir: string | undefined;

/** 候选目录，按优先级排列。 */
function candidates(): string[] {
  const home = process.env.SECONDCLASS_HOME?.trim();
  const list: string[] = [];
  if (home) list.push(resolve(home));
  list.push(join(homedir(), '.secondclass'));
  const localAppData = process.env.LOCALAPPDATA ?? process.env.XDG_STATE_HOME;
  if (localAppData) list.push(join(localAppData, 'SecondClass+'));
  list.push(resolve(LEGACY_DIR));
  return [...new Set(list)];
}

/** 目录是否真的能写：mkdir 成功不代表可写（已存在但被 ACL 拒绝时也会“成功”）。 */
function writable(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const probe = join(dir, `.write-test-${process.pid}`);
    writeFileSync(probe, 'ok');
    rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** 当前实际可用的状态目录（第一次调用时探测，之后缓存）。 */
export function stateDir(): string {
  if (resolvedDir) return resolvedDir;
  for (const dir of candidates()) {
    if (writable(dir)) {
      resolvedDir = dir;
      return dir;
    }
  }
  // 全部失败：返回默认值，后续读写会各自报错，前端会给出提示
  resolvedDir = join(homedir(), '.secondclass');
  return resolvedDir;
}

/** 确保状态目录存在（各命令启动时调用）。 */
export function ensureStateDir(): void {
  stateDir();
}

/** 默认目录（仅用于文案展示，不保证可写）。 */
export const STATE_DIR = join(homedir(), '.secondclass');

/** 解析一个状态文件的路径，并在需要时把旧位置的文件迁移过来。 */
export function stateFile(name: string, envVar?: string, baseDir?: string): string {
  const override = envVar ? process.env[envVar] : undefined;
  if (override) return resolve(override);

  const base = baseDir ?? stateDir();
  const current = join(base, name);
  if (existsSync(current)) return current;

  const legacy = resolve(join(LEGACY_DIR, name));
  if (existsSync(legacy)) {
    try {
      mkdirSync(base, { recursive: true, mode: 0o700 });
      copyFileSync(legacy, current);
      try {
        chmodSync(current, 0o600);
      } catch {
        /* Windows 上 chmod 语义有限 */
      }
      return current;
    } catch {
      return legacy;
    }
  }

  return current;
}
