#!/usr/bin/env node
/**
 * 把可执行文件上传到 GitLab 的 Package Registry（不需要 CI）。
 *
 * 用法：
 *   $env:GITLAB_TOKEN = "<Personal Access Token，需要 api 权限>"
 *   node scripts/publish-gitlab.mjs --version 0.3.0-preview
 *
 * 选项：
 *   --version <v>      包版本号（也用来拼下载地址），必填
 *   --tag <tag>        关联的 Release tag，默认 v<version>
 *   --project <path>   项目路径，默认 epicethy/secondclass-plus
 *   --base <url>       GitLab 地址，默认 https://git.ustc.edu.cn
 *   --file <path>      要上传的文件，可重复；默认 dist/secondclass-plus.exe
 *   --no-link          只上传，不在 Release 里加链接
 *   --no-upload        跳过上传，只把已有包的链接挂到 Release
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { basename } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const has = (name) => args.includes(name);

const version = arg('--version', '');
if (!version) {
  console.error('缺少 --version，例如：node scripts/publish-gitlab.mjs --version 0.3.0-preview');
  process.exit(2);
}

const token = process.env.GITLAB_TOKEN || process.env.GITLAB_PAT || '';
if (!token) {
  console.error('没有找到 token：先设置 $env:GITLAB_TOKEN = "<token>"（需要 api 权限）');
  process.exit(2);
}

const base = arg('--base', 'https://git.ustc.edu.cn').replace(/\/+$/, '');
const projectPath = arg('--project', 'epicethy/secondclass-plus');
const packageName = 'secondclass-plus';
const tag = arg('--tag', `v${version}`);
const noLink = has('--no-link');
const noUpload = has('--no-upload');
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--file' && args[i + 1]) files.push(args[i + 1]);
}
if (files.length === 0) files.push('dist/secondclass-plus.exe');

const api = (path) => `${base}/api/v4${path}`;
const headers = { 'PRIVATE-TOKEN': token };

async function findProject() {
  const res = await fetch(api(`/projects/${encodeURIComponent(projectPath)}`), { headers });
  if (!res.ok) {
    throw new Error(`查项目失败（HTTP ${res.status}）：请确认 token 权限与项目路径`);
  }
  return res.json();
}

async function upload(projectId, file) {
  const name = basename(file);
  const url = api(`/projects/${projectId}/packages/generic/${packageName}/${version}/${name}`);
  const size = statSync(file).size;
  const body = Readable.toWeb(createReadStream(file));
  // 需要 duplex 才能流式上传
  const req = new Request(url, { method: 'PUT', headers, body, duplex: 'half' });
  const res = await fetch(req);
  if (!res.ok) {
    throw new Error(`上传 ${name} 失败（HTTP ${res.status}）：${(await res.text()).slice(0, 200)}`);
  }
  const data = await res.json();
  console.log(`✔ ${name}（${(size / 1048576).toFixed(1)} MB）`);
  console.log(`  下载地址：${url}`);
  return url;
}

async function linkToRelease(projectId, fileUrl) {
  const res = await fetch(api(`/projects/${projectId}/releases/${encodeURIComponent(tag)}/assets/links`), {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'secondclass-plus.exe', url: fileUrl, link_type: 'package' }),
  });
  if (res.ok) {
    console.log(`✔ 已挂到 Release ${tag}`);
  } else {
    console.warn(`· 挂 Release 链接失败（Release ${tag} 可能还没建）：HTTP ${res.status}`);
    console.warn(`  可稍后在 GitLab 页面手动添加：${fileUrl}`);
  }
}

const project = await findProject();
console.log(`项目：${project.path_with_namespace}（id=${project.id}）`);

let lastExeUrl = '';
if (noUpload) {
  lastExeUrl = api(`/projects/${project.id}/packages/generic/${packageName}/${version}/secondclass-plus.exe`);
  console.log(`跳过上传，使用已有包地址：${lastExeUrl}`);
} else {
  for (const file of files) {
    if (!existsSync(file)) {
      console.warn(`跳过不存在的文件：${file}`);
      continue;
    }
    const url = await upload(project.id, file);
    if (file.endsWith('.exe')) lastExeUrl = url;
  }
}

if (!noLink && lastExeUrl) await linkToRelease(project.id, lastExeUrl);
