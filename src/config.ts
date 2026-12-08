/**
 * 运行时配置：集中解析 .env / 环境变量，任何缺失都在启动时立即报错，
 * 而不是等到第一次请求才发现。
 */
import { loadEnvFile } from './env.ts';
import { loadStoredCredentials } from './setup/credentials.ts';
import { isTokenExpired, loadStoredToken } from './setup/token-store.ts';

export type TotalMode = 'active' | 'lifetime';
/** 凭据来源：环境变量/.env、本机 token 文件、本机账号密码文件、或完全没有 */
export type AuthSource = 'env' | 'token-file' | 'file' | 'none';
export type AuthMode = 'token' | 'password' | 'none';

export interface AuthConfig {
  /** 实际生效的认证方式 */
  mode: AuthMode;
  username?: string;
  password?: string;
  /** 直接复用的 X-Access-Token */
  token?: string;
  /** 统一身份认证会话 Cookie，如 CASTGC=... 或 SESSION=... */
  casCookie?: string;
}

export interface Config {
  auth: AuthConfig;
  /** 凭据来源：.env、本地设置页存的凭据、或没有 */
  authSource: AuthSource;
  server: { host: string; port: number; apiToken?: string };
  cacheTtlMs: number;
  /** 目标学年，如 2026-2027；空则自动推断 */
  academicYear?: string;
  totalMode: TotalMode;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  /** 青春科大站点根地址 */
  baseUrl: string;
  /** 是否逐个核对「学时公示」名单里是否有本人（默认 true） */
  verifyPublicity: boolean;
  /** 阳光跑跑步记录 JSON 的本地路径（可选）；不填则走自动抓取或跳过 */
  sunrunRunsFile?: string;
  /** 是否自动抓取阳光跑记录（默认 true；需要配置学号密码） */
  sunrunAuto: boolean;
  /** token 模式下 token 的过期时间（毫秒）；无法解析时为 undefined */
  tokenExpiresAt?: number;
  /** token 是否已过期（仅 token 模式有意义） */
  tokenExpired?: boolean;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

function str(name: string): string | undefined {
  const v = process.env[name];
  if (v === undefined) return undefined;
  const t = v.trim();
  return t === '' ? undefined : t;
}

function int(name: string, fallback: number, min = 0, max = 65535): number {
  const raw = str(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ConfigError(`${name} 必须是 ${min}~${max} 之间的整数，当前为 "${raw}"`);
  }
  return Math.trunc(n);
}

function bool(name: string, fallback: boolean): boolean {
  const raw = str(name);
  if (raw === undefined) return fallback;
  const v = raw.toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  throw new ConfigError(`${name} 只能是 1/0、true/false，当前为 "${raw}"`);
}

export function loadConfig(options: { envPath?: string; requireAuth?: boolean } = {}): Config {
  loadEnvFile(options.envPath === undefined ? {} : { path: options.envPath });

  const envUsername = str('YOUTH_USERNAME');
  const envPassword = str('YOUTH_PASSWORD');
  const envToken = str('YOUTH_TOKEN');
  const casCookie = str('YOUTH_CAS_COOKIE');
  const requireAuth = options.requireAuth ?? true;

  // 优先级：环境变量 token > 本机 token 文件 > .env 账号密码 > 本机账号密码文件
  const storedToken = envToken ? undefined : loadStoredToken();
  const token = envToken ?? storedToken?.token;
  const storedCredentials =
    envUsername && envPassword ? undefined : loadStoredCredentials();
  const username = envUsername ?? storedCredentials?.username;
  const password = envPassword ?? storedCredentials?.password;
  const authSource: AuthSource = envToken
    ? 'env'
    : storedToken
      ? 'token-file'
      : envUsername && envPassword
        ? 'env'
        : storedCredentials
          ? 'file'
          : 'none';

  let mode: AuthMode;
  if (token) mode = 'token';
  else if (username && password) mode = 'password';
  else if (!requireAuth) mode = 'none';
  else {
    throw new ConfigError(
      [
        '缺少青春科大凭据。两种填法，任选其一：',
        '  1) 运行 `npm run login`：会用本机浏览器打开学校登录页，登录后自动保存 token（推荐，密码不经过本项目）；',
        '  2) 复制 .env.example 为 .env，填写 YOUTH_USERNAME / YOUTH_PASSWORD / YOUTH_TOKEN 任意一组。',
      ].join('\n'),
    );
  }

  const totalModeRaw = (str('TOTAL_MODE') ?? 'lifetime').toLowerCase();
  if (totalModeRaw !== 'active' && totalModeRaw !== 'lifetime') {
    throw new ConfigError(`TOTAL_MODE 只能是 active 或 lifetime，当前为 "${totalModeRaw}"`);
  }

  const year = str('ACADEMIC_YEAR');
  if (year !== undefined && !/^\d{4}-\d{4}$/.test(year)) {
    throw new ConfigError(`ACADEMIC_YEAR 格式应为 2026-2027，当前为 "${year}"`);
  }

  const logLevelRaw = (str('LOG_LEVEL') ?? 'info').toLowerCase();
  const logLevels = ['debug', 'info', 'warn', 'error'] as const;
  const logLevel = (logLevels as readonly string[]).includes(logLevelRaw)
    ? (logLevelRaw as Config['logLevel'])
    : 'info';

  const tokenExpired = token ? isTokenExpired(token) : undefined;

  return {
    authSource,
    auth: {
      mode,
      ...(username === undefined ? {} : { username }),
      ...(password === undefined ? {} : { password }),
      ...(token === undefined ? {} : { token }),
      ...(casCookie === undefined ? {} : { casCookie }),
    },
    ...(tokenExpired === undefined ? {} : { tokenExpired }),
    server: {
      host: str('HOST') ?? '0.0.0.0',
      port: int('PORT', 48231, 1, 65535),
      ...(str('API_TOKEN') === undefined ? {} : { apiToken: str('API_TOKEN') }),
    },
    cacheTtlMs: int('CACHE_TTL_SECONDS', 600, 0, 86_400) * 1000,
    ...(year === undefined ? {} : { academicYear: year }),
    totalMode: totalModeRaw,
    logLevel,
    verifyPublicity: bool('VERIFY_PUBLICITY', true),
    ...(str('SUNRUN_RUNS') === undefined ? {} : { sunrunRunsFile: str('SUNRUN_RUNS') }),
    sunrunAuto: bool('SUNRUN_AUTO', true),
    baseUrl: (str('YOUTH_BASE_URL') ?? 'https://young.ustc.edu.cn').replace(/\/+$/, ''),
  };
}
