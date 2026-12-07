/**
 * 极简 .env 解析器（零依赖）。
 *
 * 行为与 dotenv 的常用子集一致：
 * - 支持 `KEY=VALUE`、`#` 注释、空行、`export KEY=VALUE`
 * - 值可用单/双引号包裹，双引号内支持 \n \t \\ 转义
 * - 默认不覆盖已存在的 process.env（与 dotenv 一致）
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface LoadEnvOptions {
  /** .env 路径，默认当前工作目录下 .env */
  path?: string;
  /** 是否覆盖已存在的 process.env，默认 false */
  override?: boolean;
}

function unquote(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1);
  }
  // 行内注释：`VALUE # comment`（前面至少一个空格）
  return value.replace(/\s+#.*$/, '').trim();
}

/** 解析 .env 文本为键值对（不写入 process.env）。 */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
    const body = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eq = body.indexOf('=');
    if (eq <= 0) continue;
    const key = body.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    out[key] = unquote(body.slice(eq + 1));
  }
  return out;
}

/** 读取 .env 并注入 process.env（不覆盖已有变量，除非 override）。返回是否找到文件。 */
export function loadEnvFile(options: LoadEnvOptions = {}): boolean {
  const file = resolve(options.path ?? '.env');
  if (!existsSync(file)) return false;
  const parsed = parseEnv(readFileSync(file, 'utf8'));
  for (const [key, value] of Object.entries(parsed)) {
    if (value === '') continue;
    if (options.override || process.env[key] === undefined) process.env[key] = value;
  }
  return true;
}
