/**
 * 用系统默认浏览器打开一个 URL（仅本机使用）。
 * 失败时静默返回 false，由调用方提示用户手动复制链接。
 */
import { spawn } from 'node:child_process';

export function openBrowser(url: string): boolean {
  // 无图形环境 / 不希望被打断（CI、远程终端）时设 SECONDCLASS_NO_OPEN=1
  if (process.env.SECONDCLASS_NO_OPEN === '1') return false;
  const [cmd, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args as string[], { stdio: 'ignore', detached: true });
    child.on('error', () => {
      /* 没有浏览器/无权限时忽略，调用方会打印链接 */
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
