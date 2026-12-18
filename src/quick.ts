/**
 * 面向「双击就用」的最小入口。
 *
 * 双击（或不带参数）时的行为是**全自动**的：
 *   先尝试拉取学时 + 阳光跑 → 缺登录态就只问一次学号密码 → 显示学时 → 按任意键退出。
 * 没有 1/2/q 菜单，也没有多余的选择。
 *
 * 显式命令 `login` / `summary` 保留给脚本调用；想用 serve / sunrun / probe 等
 * 完整命令，请用源码版（`node src/cli.ts …`）。
 */
import { ensureStateDir } from './setup/state-dir.ts';
import { waitAnyKey } from './term.ts';
import { VERSION } from './api/server.ts';
import { runQuick, runQuickAutoSummary, runQuickTerminalLogin } from './cli.ts';

const USAGE = `SecondClass+ ${VERSION}

用法：secondclass-plus [命令]

  不带参数   自动获取学时（缺登录态时会让你输入一次学号密码），按任意键退出
  login      在终端输入学号密码（密码显示 *），只保存 token
  summary    只打印学时（不自动登录）

这个版本只包含 login 和 summary；本地服务等完整功能请用源码版。`;

async function main(): Promise<number> {
  ensureStateDir();

  const command = process.argv[2];
  const sub = process.argv[3];
  if (command === 'login') {
    if (sub === '--browser' || sub === '-b') {
      console.error('✖ 编译版不提供浏览器自动登录：在部分 Windows 上会让 Edge 崩溃（0x80000003）。');
      console.error('  直接运行 secondclass-plus login 在终端里输入即可。');
      return 2;
    }
    return runQuickTerminalLogin();
  }
  if (command === 'summary') return runQuick('summary');
  if (command === undefined) {
    if (process.stdin.isTTY || process.env.SECONDCLASS_MENU === '1') return autoFlow();
    console.log(USAGE);
    return 0;
  }

  console.log(USAGE);
  return 0;
}

/** 双击 exe 的自动流程：拉取 → 必要时登录 → 显示 → 按任意键退出。 */
async function autoFlow(): Promise<number> {
  let code = 0;
  try {
    code = await runQuickAutoSummary();
  } catch (error) {
    console.error('✖ ' + (error instanceof Error ? error.message : String(error)));
    code = 1;
  }
  await waitAnyKey('按任意键退出…');
  return code;
}

main()
  .then((code) => {
    if (code >= 0) process.exitCode = code;
  })
  .catch((error) => {
    console.error('✖ 未捕获错误：' + (error instanceof Error ? error.stack : String(error)));
    process.exitCode = 1;
  });
