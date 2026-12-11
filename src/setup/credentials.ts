/**
 * 本机凭据存储。
 *
 * 首次运行不必手动编辑 .env：访问本机设置页填一次学号密码，校验通过后
 * 以 0600 权限存到 `~/.secondclass/credentials.json`；此后启动自动读取。
 *
 * 优先级：环境变量 / .env  >  本地凭据文件  >  未配置
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { stateFile } from './state-dir.ts';

export interface StoredCredentials {
  username: string;
  password: string;
  savedAt: number;
}

export const DEFAULT_CREDENTIALS_PATH = '~/.secondclass/credentials.json';

/** 默认路径在用户目录，兼容旧的相对路径 */
export function credentialsPath(): string {
  return stateFile('credentials.json', 'SECONDCLASS_CREDENTIALS');
}

export function loadStoredCredentials(path = credentialsPath()): StoredCredentials | undefined {
  try {
    if (!existsSync(path)) return undefined;
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<StoredCredentials>;
    if (!raw.username || !raw.password) return undefined;
    return {
      username: String(raw.username),
      password: String(raw.password),
      savedAt: Number(raw.savedAt ?? 0),
    };
  } catch {
    return undefined;
  }
}

export function saveStoredCredentials(
  username: string,
  password: string,
  path = credentialsPath(),
): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const payload: StoredCredentials = { username, password, savedAt: Date.now() };
  writeFileSync(path, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* Windows 上 chmod 语义有限 */
  }
}

export function clearStoredCredentials(path = credentialsPath()): boolean {
  try {
    if (!existsSync(path)) return false;
    rmSync(path, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** 是否已经存在本地凭据文件。 */
export function hasStoredCredentials(path = credentialsPath()): boolean {
  return loadStoredCredentials(path) !== undefined;
}
