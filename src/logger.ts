/** 带级别与时间戳的极简日志器（零依赖）。 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(msg: string, extra?: unknown): void;
  info(msg: string, extra?: unknown): void;
  warn(msg: string, extra?: unknown): void;
  error(msg: string, extra?: unknown): void;
  child(scope: string): Logger;
}

export function createLogger(level: LogLevel = 'info', scope?: string): Logger {
  const min = ORDER[level];
  const emit = (lvl: LogLevel, msg: string, extra?: unknown) => {
    if (ORDER[lvl] < min) return;
    const prefix = scope ? `[${scope}]` : '';
    const line = `${new Date().toISOString()} ${lvl.toUpperCase().padEnd(5)} ${prefix} ${msg}`;
    // 日志一律走 stderr：stdout 只留给数据本身，`--json` 重定向到文件时才不会被污染
    const stream = process.stderr;
    if (extra === undefined) stream.write(line + '\n');
    else stream.write(line + ' ' + safeJson(extra) + '\n');
  };
  return {
    debug: (m, e) => emit('debug', m, e),
    info: (m, e) => emit('info', m, e),
    warn: (m, e) => emit('warn', m, e),
    error: (m, e) => emit('error', m, e),
    child: (s) => createLogger(level, scope ? `${scope}:${s}` : s),
  };
}

function safeJson(value: unknown): string {
  try {
    return typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => silentLogger,
};
