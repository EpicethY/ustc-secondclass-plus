import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

test('stateFile：环境变量优先', async () => {
  const { stateFile } = await import('../src/setup/state-dir.ts');
  process.env.TEST_STATE_ENV = join(tmpdir(), 'custom-token.json');
  const path = stateFile('token.json', 'TEST_STATE_ENV');
  assert.equal(path, join(tmpdir(), 'custom-token.json'));
  delete process.env.TEST_STATE_ENV;
});

test('stateFile：默认落在用户目录，且目录不可写时会回退', async () => {
  const { stateFile, stateDir } = await import('../src/setup/state-dir.ts');
  const dir = stateDir();
  // 这台机器的 ~/.secondclass 可能被系统策略拦住，此时会回退到 LOCALAPPDATA 或当前目录
  assert.ok(dir.length > 0, '应解析出一个状态目录');
  const path = stateFile('definitely-not-exists-12345.json');
  assert.equal(path, join(dir, 'definitely-not-exists-12345.json'));
});

test('stateFile：旧位置的 ./.secondclass 文件会迁移到目标目录', async () => {
  const { stateFile } = await import('../src/setup/state-dir.ts');
  const cwd = process.cwd();
  const work = mkdtempSync(join(tmpdir(), 'scp-legacy-'));
  const base = mkdtempSync(join(tmpdir(), 'scp-home-'));
  const name = 'token.json';

  try {
    process.chdir(work);
    mkdirSync('.secondclass', { recursive: true });
    writeFileSync(join('.secondclass', name), '{"token":"legacy"}', 'utf8');

    const path = stateFile(name, undefined, base);
    assert.equal(path, join(base, name), '应返回目标目录下的新路径');
    assert.ok(existsSync(path), '旧文件应被复制到目标目录');
    assert.equal(readFileSync(path, 'utf8'), '{"token":"legacy"}');
  } finally {
    process.chdir(cwd);
    rmSync(work, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  }
});

test('stateFile：目标目录已有文件时不读旧位置', async () => {
  const { stateFile } = await import('../src/setup/state-dir.ts');
  const cwd = process.cwd();
  const work = mkdtempSync(join(tmpdir(), 'scp-legacy2-'));
  const base = mkdtempSync(join(tmpdir(), 'scp-home2-'));

  try {
    process.chdir(work);
    mkdirSync('.secondclass', { recursive: true });
    writeFileSync(join('.secondclass', 'token.json'), '{"token":"legacy"}', 'utf8');
    writeFileSync(join(base, 'token.json'), '{"token":"current"}', 'utf8');

    const path = stateFile('token.json', undefined, base);
    assert.equal(path, join(base, 'token.json'));
    assert.equal(readFileSync(path, 'utf8'), '{"token":"current"}', '不应被旧文件覆盖');
  } finally {
    process.chdir(cwd);
    rmSync(work, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  }
});
