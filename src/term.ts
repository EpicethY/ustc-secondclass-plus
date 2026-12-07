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
