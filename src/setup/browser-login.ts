/**
 * 用本机浏览器登录并取出 token（密码不经过本项目）。
 *
 * 流程：
 *   1. 找一个 Chromium 内核浏览器（Edge / Chrome），用**临时用户目录**启动，
 *      不碰你日常的浏览器配置与 Cookie；
 *   2. 打开学校统一身份认证页（service 指向青春科大）；
 *   3. 你在真实学校页面完成登录（含二次验证）；
 *   4. 通过 CDP 读回页面 localStorage 里的平台 JWT，保存 token 后关掉这个临时浏览器。
 *
 * 零依赖：CDP 用 Node 内置 WebSocket；只有浏览器本身需要装在系统里。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Logger } from '../logger.ts';
import { parseTokenClaims } from '../core/classify.ts';

export interface BrowserLoginOptions {
  /** 学校 CAS 登录页地址（默认 id.ustc.edu.cn） */
  casBase?: string;
  /** 青春科大站点根地址 */
  baseUrl?: string;
  /** 等待用户完成登录的最长时间，默认 5 分钟 */
  timeoutMs?: number;
  /** 期望拿到 token 的页面域名（默认青春科大），测试时可覆盖 */
  expectHosts?: string[];
  /** 无头模式（仅测试/自动化用；正常登录需要可见窗口） */
  headless?: boolean;
  log?: Logger;
  /** 浏览器启动并打开页面后回调（CLI 用来提示用户） */
  onReady?: (info: { browser: string; debugPort: number }) => void;
  /** 等待登录期间的进度回调（秒） */
  onWait?: (seconds: number) => void;
  /** 登录后是否顺带走一次阳光跑 OAuth（填 authorize 地址即启用） */
  sunrunAuthorizeUrl?: string;
}

export interface BrowserLoginResult {
  token: string;
  username?: string;
  expiresAt?: number;
  browser: string;
  /** 统一身份认证会话 Cookie（SOURCEID_TGC / SESSION 等），阳光跑抓取复用，无需保存密码 */
  casCookies?: Record<string, string>;
  /** 登录后顺带走一次阳光跑 OAuth 拿到的授权码（可换 SPE-TOKEN） */
  sunrunCode?: string;
}

export class BrowserLoginError extends Error {
  override name = 'BrowserLoginError';
  readonly stage: string;
  constructor(message: string, stage: string) {
    super(message);
    this.stage = stage;
  }
}

const WINDOWS_PATHS = [
  `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
  `${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
  `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
];

const MAC_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
];

const LINUX_PATHS = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
  '/snap/bin/chromium',
];

/** 列出本机可用的 Chromium 内核浏览器（按优先级）。 */
export function findBrowsers(): string[] {
  const candidates =
    process.platform === 'win32' ? WINDOWS_PATHS : process.platform === 'darwin' ? MAC_PATHS : LINUX_PATHS;
  return candidates.filter((p): p is string => Boolean(p) && fs.existsSync(p));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 在页面里扫描 localStorage / sessionStorage，抽取所有 JWT。
 *
 * 注意：平台的存储层会给值套一层 JSON（如 {"value":"eyJ…","expire":…}），
 * 所以不能判断「值以 eyJ 开头」，必须在字符串里正则匹配。
 */
export const SCAN_STORAGE_SCRIPT = `(() => {
  const hits = [];
  const re = /eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+/g;
  const scan = (store) => {
    try {
      if (!store) return;
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (!key) continue;
        const value = store.getItem(key);
        if (typeof value !== 'string') continue;
        let m;
        re.lastIndex = 0;
        while ((m = re.exec(value)) !== null) hits.push(m[0]);
      }
    } catch (e) {}
  };
  scan(window.localStorage);
  scan(window.sessionStorage);
  return Array.from(new Set(hits)).join('\\n');
})()`;

const READ_HOST = 'location.host';

/**
 * 从浏览器里取出统一身份认证会话 Cookie（USTC 用的是 SOURCEID_TGC + SESSION）。
 * 拿不到就返回 undefined——阳光跑会退回「需要密码」的路径，不影响主流程。
 */
async function readCasCookies(cdp: CdpSession | undefined): Promise<Record<string, string> | undefined> {
  if (!cdp) return undefined;
  try {
    const result = await cdp.send<{ cookies?: { name: string; value: string; domain: string }[] }>(
      'Network.getAllCookies',
    );
    const picked: Record<string, string> = {};
    for (const cookie of result.cookies ?? []) {
      if (!cookie.domain.includes('ustc.edu.cn')) continue;
      if (/^(_ga|_gid|Hm_|hm_)/.test(cookie.name)) continue;
      picked[cookie.name] = cookie.value;
    }
    return Object.keys(picked).length > 0 ? picked : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 登录后（浏览器里 CAS 会话仍然有效）顺带走一次阳光跑 OAuth，抓回授权码。
 * 拿不到就返回 undefined，不影响主登录流程。
 */
async function captureSunrunCode(
  cdp: CdpSession | undefined,
  authorizeUrl: string,
  timeoutMs = 20_000,
  log?: Logger,
): Promise<string | undefined> {
  if (!cdp) return undefined;
  try {
    await cdp.send('Page.enable');
    const nav = await cdp.send<{ errorText?: string }>('Page.navigate', { url: authorizeUrl });
    if (nav.errorText) log?.debug(`阳光跑授权导航失败：${nav.errorText}`);

    const deadline = Date.now() + timeoutMs;
    let lastHref = '';
    while (Date.now() < deadline) {
      await sleep(400);
      let href = '';
      try {
        const res = await cdp.send<{ result?: { value?: string } }>('Runtime.evaluate', {
          expression: 'location.href',
          returnByValue: true,
        });
        href = res.result?.value ?? '';
      } catch {
        // 导航过程中执行上下文会被销毁，忽略这一轮继续等
        continue;
      }
      lastHref = href;
      // 两种落地形态都算成功：
      //   1) /sunshine/login/ustc/loginRedirect?code=OC-…（CAS 授权码）
      //   2) 被服务端 302 到 H5 后的 spe-sunshine-student-h5/#/?code=<hex>（内部码）
      const match = /[?&]code=([0-9a-zA-Z-]{10,})/.exec(href);
      if (match && (href.includes('tc.ustc.edu.cn') || href.includes('/sunshine/'))) return match[1];
    }
    log?.debug(`阳光跑授权没等到位，最后停在：${lastHref.slice(0, 160)}`);
    return undefined;
  } catch (error) {
    log?.debug(`阳光跑授权失败：${(error as Error).message}`);
    return undefined;
  }
}

class CdpSession {
  private ws: WebSocket;
  private seq = 0;
  private readonly pending = new Map<number, (msg: unknown) => void>();
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener('message', (event) => {
      let msg: { id?: number; result?: unknown; error?: unknown };
      try {
        msg = JSON.parse(String((event as MessageEvent).data));
      } catch {
        return;
      }
      if (typeof msg.id === 'number') {
        const resolve = this.pending.get(msg.id);
        if (resolve) {
          this.pending.delete(msg.id);
          resolve(msg);
        }
      }
    });
    this.ws.addEventListener('close', () => {
      this.closed = true;
    });
  }

  static async connect(url: string): Promise<CdpSession> {
    const ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP 连接超时')), 5000);
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error('CDP 连接失败'));
        },
        { once: true },
      );
    });
    return new CdpSession(ws);
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error('CDP 已关闭'));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 调用超时：${method}`));
      }, 10_000);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        const m = msg as { result?: T; error?: { message?: string } };
        if (m.error) reject(new Error(m.error.message ?? 'CDP 返回错误'));
        else resolve(m.result as T);
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      /* 忽略 */
    }
  }
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

interface PageTarget {
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

export async function loginWithBrowser(options: BrowserLoginOptions = {}): Promise<BrowserLoginResult> {
  const base = (options.baseUrl ?? 'https://young.ustc.edu.cn').replace(/\/+$/, '');
  const casBase = (options.casBase ?? 'https://id.ustc.edu.cn').replace(/\/+$/, '');
  const service = `${base}/login/sc-wisdom-group-learning/`;
  const loginUrl = `${casBase}/cas/login?service=${encodeURIComponent(service)}`;
  const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
  const log = options.log;

  const browsers = findBrowsers();
  if (browsers.length === 0) {
    throw new BrowserLoginError(
      '没有找到 Edge / Chrome，无法用浏览器登录。请改用 npm run login -- --password',
      'browser-missing',
    );
  }
  const hosts = options.expectHosts ?? ['young.ustc.edu.cn'];
  const browser = browsers[0]!;

  let child: ChildProcess | undefined;
  let cdp: CdpSession | undefined;
  // 是否已经停在青春科大页面上（用于超时后给出更准的提示）
  let reachedSite = false;
  let profile = '';
  let debugPort = 0;

  // 浏览器偶发启动失败（安全软件扫描新配置目录、端口被占）时重试几次
  const launch = async (): Promise<boolean> => {
    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scp-login-'));
    debugPort = 9300 + Math.floor(Math.random() * 500);
    child = spawn(
      browser,
      [
        ...(options.headless ? ['--headless=new'] : []),
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-features=Translate,MediaRouter',
        // Node 的 WebSocket 会带 Origin 头，Chromium 默认拒绝这类 CDP 连接
        '--remote-allow-origins=*',
        ...(options.headless ? [] : ['--new-window']),
        loginUrl,
      ],
      { stdio: 'ignore', detached: true },
    );
    child.unref();
    child.on('error', () => {
      /* 启动失败在下面的端点轮询里会体现 */
    });
    log?.debug(`已启动浏览器：${browser}（调试端口 ${debugPort}）`);

    for (let i = 0; i < 40; i++) {
      await sleep(300);
      try {
        await fetchJson(`http://127.0.0.1:${debugPort}/json/version`);
        return true;
      } catch {
        /* 继续等 */
      }
    }
    return false;
  };

  try {
    let launched = false;
    for (let attempt = 1; attempt <= 3 && !launched; attempt++) {
      launched = await launch();
      if (!launched) {
        log?.warn(`浏览器第 ${attempt} 次启动未就绪，清理后重试`);
        try {
          child?.kill();
        } catch {
          /* 已退出 */
        }
        await sleep(500);
        try {
          fs.rmSync(profile, { recursive: true, force: true });
        } catch {
          /* 忽略 */
        }
      }
    }
    if (!launched) {
      throw new BrowserLoginError(
        '浏览器没能打开调试端口（可能被安全软件拦截）。可以用 npm run login -- --password 走本机表单',
        'cdp-unavailable',
      );
    }
    options.onReady?.({ browser, debugPort });

    const deadline = Date.now() + timeoutMs;
    const startedAt = Date.now();
    while (Date.now() < deadline) {
      await sleep(1000);
      const elapsed = Math.round((Date.now() - startedAt) / 1000);
      if (elapsed % 5 === 0) options.onWait?.(elapsed);
      if (child && child.exitCode !== null) {
        throw new BrowserLoginError(
          '浏览器启动后立刻退出（可能被安全软件、组策略或企业策略拦截了调试端口）',
          'browser-exited',
        );
      }
      let targets: PageTarget[];
      try {
        targets = await fetchJson<PageTarget[]>(`http://127.0.0.1:${debugPort}/json/list`);
      } catch (error) {
        log?.debug(`读取 /json/list 失败：${(error as Error).message}`);
        continue;
      }
      const casHost = new URL(casBase).hostname;
      const target = targets.find(
        (t) =>
          t.type === 'page' &&
          t.webSocketDebuggerUrl &&
          [...hosts, casHost].some((h) => t.url.includes(h)),
      );
      log?.debug(`页面目标 ${targets.length} 个：${targets.map((t) => t.url || '(空)').join(' | ')}`);
      if (!target?.webSocketDebuggerUrl) continue;

      if (!cdp) {
        try {
          cdp = await CdpSession.connect(target.webSocketDebuggerUrl);
          // 让浏览器先建立执行上下文，个别版本不 enable 时 evaluate 会一直无响应
          await cdp.send('Runtime.enable').catch(() => undefined);
        } catch (error) {
          log?.debug('CDP 连接失败：' + (error as Error).message);
          continue;
        }
      }

      let host = '';
      try {
        const res = await cdp.send<{ result?: { value?: string } }>('Runtime.evaluate', {
          expression: READ_HOST,
          returnByValue: true,
        });
        host = res.result?.value ?? '';
      } catch (error) {
        log?.debug('读取 host 失败：' + (error as Error).message);
        cdp.close();
        cdp = undefined;
        continue;
      }

      if (!hosts.some((h) => host === h || host.endsWith('.' + h) || host.includes(h))) continue;
      reachedSite = true;
      log?.debug(`当前页 host=${host}，开始读取 localStorage`);

      let tokens = '';
      try {
        const res = await cdp.send<{ result?: { value?: string } }>('Runtime.evaluate', {
          expression: SCAN_STORAGE_SCRIPT,
          returnByValue: true,
        });
        tokens = res.result?.value ?? '';
      } catch {
        continue;
      }
      if (!tokens) continue;

      const now = Date.now();
      const usable = tokens
        .split('\n')
        .map((t) => t.trim())
        .filter(Boolean)
        .map((token) => ({ token, claims: parseTokenClaims(token) }))
        .filter((x) => !x.claims?.exp || x.claims.exp * 1000 > now)
        .sort((a, b) => Number(Boolean(b.claims?.username)) - Number(Boolean(a.claims?.username)));

      const best = usable[0];
      if (!best) continue;
      // 顺带把统一身份认证会话 Cookie 取出来：阳光跑（tc.ustc.edu.cn）用它做 OAuth，
      // 这样「浏览器登录取 token」的用户不用再保存密码。
      const casCookies = await readCasCookies(cdp);
      // 更可靠的做法：此刻浏览器里的 CAS 会话一定有效，直接把阳光跑的授权码也拿下来
      const sunrunCode = options.sunrunAuthorizeUrl
        ? await captureSunrunCode(cdp, options.sunrunAuthorizeUrl, 20_000, log)
        : undefined;
      return {
        token: best.token,
        ...(best.claims?.username ? { username: best.claims.username } : {}),
        ...(best.claims?.exp ? { expiresAt: best.claims.exp * 1000 } : {}),
        browser,
        ...(casCookies ? { casCookies } : {}),
        ...(sunrunCode ? { sunrunCode } : {}),
      };
    }
    throw new BrowserLoginError(
      reachedSite
        ? '已经打开青春科大页面，但页面存储里找不到登录 token（平台可能改版了）。请改用 --password 模式'
        : '等待登录超时，页面没有跳到青春科大。可以再试一次，或改用 --password 模式',
      'timeout',
    );
  } finally {
    cdp?.close();
    if (child && child.pid) {
      try {
        child.kill();
      } catch {
        /* 已退出 */
      }
    }
    await sleep(400);
    for (let i = 0; i < 5; i++) {
      try {
        fs.rmSync(profile, { recursive: true, force: true });
        break;
      } catch {
        await sleep(300);
      }
    }
  }
}
