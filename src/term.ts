/**
 * 终端宽度工具。
 *
 * 进度提示要靠「显示宽度」才能擦干净：中文与全角符号在终端里占 2 列，
 * 按字符数补空格会留下一半残影。
 */

/** 计算字符串在终端里的显示宽度（CJK 全角 2 列，其余 1 列）。 */
export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe4f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      code >= 0x20000;
    width += wide ? 2 : 1;
  }
  return width;
}

/**
 * 读一行终端输入。
 *
 * 不用 `node:readline`：Bun 的实现在 Windows 控制台上会 `setRawMode failed with errno: 1`，
 * 编译成 exe 后菜单直接崩。这里直接在 stdin 上按 `\n` 切行，不碰 raw mode。
 */
export function readLine(prompt: string): Promise<string> {
  process.stdout.write(prompt);
  return new Promise((resolve) => {
    let buffer = '';
    let settled = false;

    const finish = (line: string) => {
      if (settled) return;
      settled = true;
      process.stdin.off('data', onData);
      process.stdin.off('end', onEnd);
      try {
        process.stdin.pause();
      } catch {
        /* ignore */
      }
      resolve(line);
    };

    const onData = (chunk: Buffer | string) => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const newline = buffer.indexOf('\n');
      if (newline >= 0) finish(buffer.slice(0, newline).replace(/\r$/, ''));
    };
    // 管道输入读完就当作退出
    const onEnd = () => finish('q');

    process.stdin.setEncoding('utf8');
    process.stdin.on('data', onData);
    process.stdin.on('end', onEnd);
    process.stdin.resume();
  });
}

/**
 * 等用户「按任意键」。
 *
 * 不用 readLine（那要回车）：Windows 上借 PowerShell 的 [Console]::ReadKey（Bun 无法进 raw mode），
 * 其它平台退回读一行。非交互环境（管道 / CI）直接返回，避免卡住。
 */
export async function waitAnyKey(prompt = '按任意键退出…'): Promise<void> {
  if (!process.stdin.isTTY) return;
  if (process.platform !== 'win32') {
    await readLine(prompt);
    return;
  }
  const { spawn } = await import('node:child_process');
  const text = prompt.replace(/'/g, "''");
  const script = `[Console]::Error.Write('${text}'); $null = [Console]::ReadKey($true)`;
  await new Promise<void>((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', script], { stdio: 'inherit' });
    const done = () => resolve();
    child.once('exit', done);
    child.once('error', done);
  });
}
