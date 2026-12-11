/**
 * 本机 token 存储。
 *
 * `npm run login` 用浏览器登录后只保存 token（不保存密码），
 * 存到 `.secondclass/token.json`，默认 7 天过期；过期后重新执行 `npm run login`。
 *
 * 优先级：环境变量 YOUTH_TOKEN > 本机 token 文件 > 本机账号密码文件 > 未配置
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { stateFile } from './state-dir.ts';

export interface StoredToken {
  token: string;
  /** 保存时间（毫秒） */
  savedAt: number;
  /** 过期时间（毫秒，来自 JWT exp） */
  expiresAt?: number;
  username?: string;
  /** 从哪个浏览器拿到的，仅用于提示 */
  source?: string;
  /** 统一身份认证会话 Cookie（SOURCEID_TGC / SESSION 等），阳光跑抓取用，避免保存密码 */
  casCookies?: Record<string, string>;
}

export const DEFAULT_TOKEN_PATH = '.secondclass/token.json';

/** 默认路径在用户目录（~/.secondclass/token.json），兼容旧的相对路径 */
export function tokenPath(): string {
  return stateFile('token.json', 'SECONDCLASS_TOKEN_FILE');
}

export function loadStoredToken(path = tokenPath()): StoredToken | undefined {
  try {
    if (!existsSync(path)) return undefined;
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<StoredToken>;
    if (!raw.token || typeof raw.token !== 'string') return undefined;
    return {
      token: raw.token,
      savedAt: Number(raw.savedAt ?? 0),
      ...(raw.expiresAt !== undefined ? { expiresAt: Number(raw.expiresAt) } : {}),
      ...(raw.username ? { username: String(raw.username) } : {}),
      ...(raw.source ? { source: String(raw.source) } : {}),
      ...(raw.casCookies && typeof raw.casCookies === 'object'
        ? { casCookies: raw.casCookies as Record<string, string> }
        : {}),
    };
  } catch {
    return undefined;
  }
}

export function saveStoredToken(
  data: {
    token: string;
    expiresAt?: number;
    username?: string;
    source?: string;
    casCookies?: Record<string, string>;
  },
  path = tokenPath(),
): StoredToken {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const payload: StoredToken = {
    token: data.token,
    savedAt: Date.now(),
    ...(data.expiresAt !== undefined ? { expiresAt: data.expiresAt } : {}),
    ...(data.username ? { username: data.username } : {}),
    ...(data.source ? { source: data.source } : {}),
    ...(data.casCookies ? { casCookies: data.casCookies } : {}),
  };
  writeFileSync(path, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* Windows 上 chmod 语义有限 */
  }
  return payload;
}

export function clearStoredToken(path = tokenPath()): boolean {
  try {
    if (!existsSync(path)) return false;
    rmSync(path, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** token 是否已过期（按 JWT exp 判断；解析不出 exp 时视为不过期，交给接口判定）。 */
export function isTokenExpired(token: string, now = Date.now()): boolean {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return false;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes)) as { exp?: number };
    if (typeof claims.exp !== 'number') return false;
    return claims.exp * 1000 <= now;
  } catch {
    return false;
  }
}
