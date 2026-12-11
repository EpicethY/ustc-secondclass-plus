/**
 * 面向「双击就用」的最小入口。
 *
 * 只提供两件事：`login`（登录一次）和 `summary`（看学时）。
 * 想用 serve / sunrun / probe 等完整命令，请用源码版（`node src/cli.ts …`）。
 */
import { ensureStateDir } from './setup/state-dir.ts';
import { readLine } from './term.ts';
import { VERSION } from './api/server.ts';
import { runQuick, runQuickTerminalLogin } from './cli.ts';

const USAGE = `SecondClass+ ${VERSION}

用法：secondclass-plus <命令>

  login     在终端输入学号密码（密码不回显），登录后只保存 token
  summary   查看学时（默认）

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
    if (process.stdin.isTTY || process.env.SECONDCLASS_MENU === '1') return interactiveMenu();
    console.log(USAGE);
    return 0;
  }

  console.log(USAGE);
  return 0;
}

/** 双击 exe 时的极简菜单。 */
async function interactiveMenu(): Promise<number> {
  // 不用 node:readline：Bun 在 Windows 控制台会 setRawMode EPERM
  for (;;) {
    console.log(`\nSecondClass+ ${VERSION}`);
    console.log('  1) 登录（终端输入学号密码，只保存 token）');
    console.log('  2) 查看学时');
    console.log('  q) 退出');
    const answer = (await readLine('\n请选择：')).trim().toLowerCase();

    if (answer === 'q' || answer === 'quit') return 0;
    if (answer !== '1' && answer !== '2') {
      console.log('请输入 1、2 或 q。');
      continue;
    }

    try {
      await (answer === '1' ? runQuickTerminalLogin() : runQuick('summary'));
    } catch (error) {
      console.error('✖ ' + (error instanceof Error ? error.message : String(error)));
    }
    await readLine('\n按回车回到菜单…');
  }
}

main()
  .then((code) => {
    if (code >= 0) process.exitCode = code;
  })
  .catch((error) => {
    console.error('✖ 未捕获错误：' + (error instanceof Error ? error.stack : String(error)));
    process.exitCode = 1;
  });
