# 接入指南

三种接入方式，按「密码是否离开设备」排序：

| 方式 | 凭据 | 需要服务器 | 适合 |
| --- | --- | --- | --- |
| **A. WebView 注入脚本** | 不碰密码，用页面里的 token | 不需要 | 手机 App（鸿蒙 / Android / iOS） |
| B. 本机 HTTP 服务 | 本机 `.env` | 本机或局域网 | PC、脚本、自动化 |
| C. npm 库 | 本机 `.env` | 不需要 | 你自己的 Node 项目 |

手机端推荐 A：**不需要密码、不需要服务器、不扩大信任边界**，和你现有的「本地存密码 + WebView 自动填充」架构完全兼容——实际上你连自动填充都不用改，只是登录后多注入一段脚本。

> **为什么手机端不做「本地服务」**：本项目主体是 Node 程序（`node:http` / `node:fs` / CDP 登录），
> 而鸿蒙 App 里没有 Node 运行时，ArkTS 也没有直接求值任意 JS 的通用能力（页面 JS 只能在 WebView 里跑）。
> 用 `@ohos.net.socket` 手写一个 HTTP 端口技术上可行，但那样采集逻辑得用 ArkTS 重写一遍（双份维护），
> 而收益只有「让别的 App 来连」。所以手机端的正解是 A：脚本直接跑在 WebView 的页面里，
> 逻辑与 CLI/服务端**同源**（共用 `src/core/classify.ts`），平台改版只改一处。

---

## A. WebView 注入脚本

产物：`dist/young-collector.js`（24 KB，单文件、无第三方依赖、无密码逻辑）。

### 原理

```
App 打开 young.ustc.edu.cn 的登录页
   ├─ 用户登录（复用你现有的账号密码自动填充）
   └─ 登录成功后，页面 localStorage 里出现平台 JWT（7 天有效）
        └─ 注入 young-collector.js
             ├─ 从 localStorage 找到 JWT
             ├─ 读 JWT 载荷拿到学号（payload.username）
             ├─ 用 token 调平台接口：模块学时 / 我的报名 / 项目详情 / 公示名单
             └─ 归类成 JSON 回传给原生层（含 needLogin 标记）
```

token 是 JWT，载荷里就有 `username`，所以**整个流程不涉及密码**；token 过期就返回 `needLogin: true`，App 重新走登录页即可。

### 返回结构

```jsonc
{
  "ok": true,
  "needLogin": false,
  "loginUrl": "https://young.ustc.edu.cn/login/sc-wisdom-group-learning/",
  "collectedAt": "2026-12-07T08:12:00.000Z",
  "student": { "username": "PB21000000" },
  "academicYear": "2026-2027",
  "modules": [
    { "code": "d", "name": "德", "approvedThisYear": 12.5, "pending": 0,
      "enrolledOpen": 0, "approvedAllYears": 12.5, "total": 12.5,
      "pendingItems": [], "enrolledItems": [] }
  ],
  "totals": { "approvedThisYear": 57.5, "pending": 11.5, "enrolledOpen": 1,
              "approvedAllYears": 57.5, "total": 69 },
  "text": "德：本学年 12.5（+0）| 已报名但未结束 0 | 总 12.5\n…",
  "warnings": []
}
```

未登录时：

```jsonc
{ "ok": false, "needLogin": true, "loginUrl": "https://young.ustc.edu.cn/login/sc-wisdom-group-learning/",
  "reason": "页面里没有可用的登录 token" }
```

**注意 `needLogin` 不是错误**：按正常的登录引导处理即可，不要弹错误提示。

### 挂到 WebView 上（ArkTS 骨架）

```ts
import { webview } from '@kit.ArkWeb';

@Entry
@Component
struct SecondClassPage {
  controller: webview.WebviewController = new webview.WebviewController();
  private loginUrl = 'https://young.ustc.edu.cn/login/sc-wisdom-group-learning/';

  aboutToAppear(): void {
    // 注入脚本通过这个桥把结果送回来
    this.controller.registerJavaScriptProxy(
      { onCollectResult: (id: string, json: string) => this.onResult(id, json) },
      'NativeBridge',
      ['onCollectResult'],
    );
    this.controller.refresh();
  }

  build() {
    Column() {
      Web({ src: this.loginUrl, controller: this.controller })
        .javaScriptAccess(true)
        .domStorageAccess(true)      // 必须：localStorage 依赖存储权限
        .onPageEnd(() => this.tryCollect())
    }
  }

  /** 只在青春科大页面注入；CAS 登录页（id.ustc.edu.cn）不要注入 */
  private tryCollect(): void {
    const url = this.controller.getUrl();
    if (!url.startsWith('https://young.ustc.edu.cn')) return;

    if (!this.injected) {
      this.controller.runJavaScript(readRaw('young-collector.js'));
      this.injected = true;
    }
    this.controller.runJavaScript(`window.SecondClassPlus.collectWithCallback('c1')`);
  }

  private onResult(id: string, json: string): void {
    const result = JSON.parse(json);
    if (!result.ok && result.needLogin) {
      // 还没登录：保持/跳回登录页（你原有的登录页流程）
      this.controller.loadUrl(result.loginUrl);
      return;
    }
    if (!result.ok) {
      console.warn('采集失败：' + result.reason);
      return;
    }
    // result.modules / result.totals / result.text 都可以直接用
  }
}
```

`readRaw` 可以用 `resourceManager.getRawFileContent('young-collector.js')` 读取并转成字符串；把 `dist/young-collector.js` 放进 `resources/rawfile/` 即可。

### 也可以主动取

```ts
this.controller.runJavaScript(`window.SecondClassPlus.collectJson().then(j => window.NativeBridge.onCollectResult('c1', j))`);
```

或直接 `collect()` 拿对象（此时用 `runJavaScriptExt` 只能拿到 Promise 对象，建议用上面的回调写法）。

### 常见坑

| 现象 | 原因 / 处理 |
| --- | --- |
| `needLogin: true` 但用户明明登录了 | 页面还没跳回 SPA；等 `onPageEnd` 且 URL 是 `young.ustc.edu.cn` 再注入 |
| `token 里没有学号信息` | 拿到的是别的 JWT（比如教务系统）；用 `collect({ token })` 显式指定 |
| 注入后 `window.SecondClassPlus` 是 undefined | 脚本被 CSP 拦了，或注入到了跨域页面；只在同源页面注入 |
| 学时比平台页面多 | 正常：本项目补上了「公示中」；若要多算就关 `verifyPublicity: false`（不推荐） |

---

## B. 本机 HTTP 服务

```bash
npm run login             # 首次：浏览器里填一次学号密码，存到本机
npm start                 # http://127.0.0.1:48231
```

不需要手动写 `.env`：`npm run login` 会起一个只监听 `127.0.0.1` 的临时页面
（带一次性令牌），提交后当场登录校验，成功才写入 `.secondclass/credentials.json`，
然后命令自动退出。之后 `npm start` 直接可用。

```bash
curl http://127.0.0.1:48231/api/v1/data      # 纯数据
curl http://127.0.0.1:48231/api/v1/summary.txt
```

凭据只存在本机，不外发。适合 PC 上的脚本、桌面小组件、自建面板。

---

## C. npm 库

```ts
import { CreditService, loadConfig, formatSummaryText } from 'secondclass-plus';

const service = new CreditService({ config: loadConfig() });
console.log(formatSummaryText(await service.getSummary()));
```

---

## 三种方式的一致性

A、B、C 共用同一份归类逻辑（`src/core/classify.ts` + `src/model/credits.ts`），
所以同一时刻三处算出来的数是相同的。已用真实账号验证：注入脚本与 CLI 都得到
`总 69（公示中 11.5，已发放 57.5）`。

改逻辑时只需要改 `src/core/`，然后：

```bash
npm run build:collector   # 重新生成 dist/young-collector.js
npm run smoke:collector   # 用本地 token 在 Node 里模拟 WebView 跑一遍
```
