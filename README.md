# SecondClass+

[![CI](https://github.com/EpicethY/ustc-secondclass-plus/actions/workflows/ci.yml/badge.svg)](https://github.com/EpicethY/ustc-secondclass-plus/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> 让青春科大（young.ustc.edu.cn）的二课学时「一次看全」。
> 后端服务 + 命令行 + 可复用库，其他项目一个 GET 就能拿到完整学时视图。

## 为什么要做

青春科大现有学时页面只统计**已完成结项、学时审核通过**的项目：

| 学时状态 | 平台页面 | SecondClass+ |
| --- | --- | --- |
| 已结项、审核通过（已生效） | ✅ 显示 | ✅ 本学年学时 |
| 学时公示中 / 追加学时公示 | ❌ 不显示 | ✅ 显示为 `（+x）` |
| 学时申请中（公示结束、学时还没发） | ❌ 不显示 | ✅ 按项目有效学时计入 `（+x）` |
| 已报名但项目未结束 | ❌ 不显示 | ✅ 单列「已报名但未结束」 |
| 五育模块（德智体美劳）分项 | ✅ | ✅ 分项 + 合计 |

于是你看到的本学年学时，往往比实际「在路上的」少一截。SecondClass+ 把这三类数据
拼成一行就能读完的视图：

```
德：本学年 10（+3）| 已报名但未结束 0 | 总 21
智：本学年 12.5（+2.5）| 已报名但未结束 0 | 总 23.5
体：本学年 6（+0）| 已报名但未结束 2 | 总 9
美：本学年 4（+0）| 已报名但未结束 1.5 | 总 7
劳：本学年 2（+1）| 已报名但未结束 0 | 总 6
总学时：60（+6.5）（已发放 60，本学年 34.5）
```

读法：
- `本学年 10（+3）` —— 本学年**已发放** 10 学时，另有 3 学时在公示期；
- `已报名但未结束 0` —— 报名了但项目还没结束，**不计入总**，只是提示；
- `总 21` —— 从第一学年到当前学年「已发放 + 在途」。

## 四种用法

1. **注入到 App 的 WebView（手机端，推荐）**：把 `dist/young-collector.js` 注入已登录的
   青春科大页面，直接拿到 JSON —— **不需要密码、不需要服务器**，见 [INTEGRATION.md](INTEGRATION.md)。
2. **当服务跑**：`npm start`，别的应用（小程序、桌面小组件、日程/笔记类 App）直接
   `GET /api/v1/data`、`/api/v1/summary` 或 `/api/v1/summary.txt`。
3. **当命令行用**：`npm run summary` 在终端里看，或写进 shell 提示符、状态栏脚本。
4. **当库用**：`import { CreditService } from 'secondclass-plus'`，在你自己的 Node 项目里调用。

## 快速开始

**不需要安装 Node**：下载 `secondclass-plus.exe`，双击打开即可。

**双击后是全自动的**，没有任何菜单：

1. 从 [Releases](https://github.com/EpicethY/ustc-secondclass-plus/releases) 下载
   `secondclass-plus.exe`（Windows x64，约 110 MB，单文件无依赖）；
2. 双击后它会**先尝试拉取学时和阳光跑**；
3. 如果还没登录（或 token / 阳光跑登录态过期），才会让你**输入一次学号与密码**
   （密码显示 `*`，只保存 token，不保存密码）；
4. 成功后直接显示学时，**按任意键退出**。

输出长这样：

```
德：本学年 4（+0）| 已报名但未结束 0 | 总 22
智：本学年 5（+1）| 已报名但未结束 1 | 总 23.5
体：本学年 3（+1）| 已报名但未结束 0 | 总 22 | 阳光跑折算 4学时+0.1km
美：本学年 2（+1.5）| 已报名但未结束 0 | 总 21.5
劳：本学年 0（+6）| 已报名但未结束 0 | 总 24
总学时：103.5（+9.5）（已发放 103.5，本学年 14）
```

也可以在命令行里用：

```powershell
secondclass-plus.exe           # 自动：拉取 →（必要时登录）→ 显示 → 按任意键退出
secondclass-plus.exe login     # 只登录（终端输入学号密码，密码显示 *，只保存 token）
secondclass-plus.exe summary   # 只打印学时（不自动登录）
```

> 编译版只提供**终端登录**。浏览器自动登录（临时配置拉起 Edge 再通过 CDP 读 token）在个别
> Windows 上会让 Edge 崩溃（`0x80000003`），所以不在 exe 里提供；需要它请用源码版
> `node src/cli.ts login --browser`。
>
> 登录态与缓存在 `~/.secondclass/`；如果这个目录被系统策略拦住，会自动退到
> `%LOCALAPPDATA%\SecondClass+` 或当前目录的 `.secondclass`（也可用 `SECONDCLASS_HOME` 指定）。
> `token` 约 7 天过期；阳光跑的登录态更短（几小时到一天），过期会提示重新登录。

> 想用本地 HTTP 服务（`serve`）、阳光跑单独查看（`sunrun`）、排查（`probe`）等完整功能，
> 用源码版或编译完整版：`npm run build:exe:full`（见 [不装 Node 也能用](#不装-node-也能用单文件可执行程序)）。

**登录就是「终端里填一次学号密码」**：

1. 运行时提示 `学号：` 与 `密码：`，输入的每个字符显示为 `·`，明文不会回显、也不经过网页；
2. 程序拿它向学校统一身份认证 (`id.ustc.edu.cn`) 换一次登录票据，再换成平台的
   `X-Access-Token`；
3. **只保存 token，密码不落盘**，存到 `~/.secondclass/token.json`（权限 600）。

密码只用于这一次登录请求，本项目不保存、不打日志。代价是 **token 约 7 天过期**，到期后
重新登录一次即可（不会自动弹窗，需要时再登录）。

> 浏览器自动登录（`login --browser`，源码版可用）会拉起临时配置的 Edge 并在页面里登录，
> 通过 CDP 读回 token；个别 Windows 上会让 Edge 崩溃，所以编译版不提供。

### 用源码运行（需要 Node.js ≥ 22.18）

```bash
git clone https://github.com/EpicethY/ustc-secondclass-plus.git SecondClass+
cd SecondClass+
npm run login      # ① 用本机浏览器打开学校登录页，登录后自动取回 token
npm run summary    # ② 看结果
```

```bash
npm run summary            # 终端里看结果
npm start                  # 启动 HTTP 服务，默认 http://127.0.0.1:48231
npm run summary -- --json  # 数据 + 展示文本（结构化）
npm run summary -- --data  # 只要数据，不带任何格式
node src/cli.ts summary --demo   # 没有账号也能看效果
```

**兜底方案**（没有 Chromium、或安全软件拦了调试端口）：

```bash
npm run login -- --password   # 打开本机表单页，填学号密码；只保存 token，不存密码
```

这种方式会把密码存在本机文件里（600），好处是可以自动续期、不用每 7 天重登。

> 也可以完全不用登录命令：复制 `.env.example` 为 `.env` 并填写 `YOUTH_USERNAME` /
> `YOUTH_PASSWORD` / `YOUTH_TOKEN` 任意一组，优先级最高。

## 不装 Node 也能用（单文件可执行程序）

`secondclass-plus.exe` 是**最小版**：双击时自动拉取学时（缺登录态才问一次学号密码），
也可以显式用 `login` / `summary`：

```bash
npm install -g bun        # 只有构建时需要 Bun，一次性
npm run build:exe         # → dist/secondclass-plus.exe（Windows x64，约 110 MB）
```

编译**完整版**（多出 `serve` / `sunrun` / `probe` / `logout`，行为与 `node src/cli.ts` 一致）：

```bash
npm run build:exe:full    # → dist/secondclass-plus-full.exe
```

```powershell
.\dist\secondclass-plus-full.exe login
.\dist\secondclass-plus-full.exe summary
.\dist\secondclass-plus-full.exe serve      # http://127.0.0.1:48231
.\dist\secondclass-plus-full.exe sunrun
```

说明：

- 体积来自内置的 JS 运行时（Bun），换来的是**零依赖**：拷走一个 exe 就能跑；
- **登录态跟着用户走**：token、凭据、阳光跑缓存都在 `~/.secondclass/`，所以 exe 放在任何目录
  （包括 U 盘、桌面临时目录）都能用同一份登录态；旧版本的 `./.secondclass/` 会在首次运行时自动迁移；
- 跨平台各编各的（Bun 交叉编译按平台出产物）：
  `bun build --compile --target=bun-linux-x64 src/cli.ts --outfile dist/secondclass-plus`
  （macOS 用 `bun-darwin-arm64` / `bun-darwin-x64`）；
- 只用 Node 的用户什么都不用改，原来的 `npm run …` 照旧。

### 给 exe 签名（Windows）

未签名的 exe 会被 Windows 和安全软件当成「未知程序」拦一下。仓库里有 `scripts/sign-exe.ps1`：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\sign-exe.ps1          # 签名
powershell -ExecutionPolicy Bypass -File scripts\sign-exe.ps1 -Trust   # 顺带信任这张自签名证书
```

| 证书来源 | 怎么给 |
| --- | --- |
| 买来的代码签名证书 | `SIGN_PFX` + `SIGN_PFX_PASSWORD`（推荐：SmartScreen 不再拦） |
| 本机证书库已有的 | `SIGN_SHA1=<指纹>` |
| 都没有（默认） | 现场生成一张自签名证书，**只对自己这台机器有效** |

说明：

- **自签名的作用有限**：它能让「未知发布者」变成你自己的名字，但 Windows 仍会弹 SmartScreen
  （没有信誉积累）。想彻底不拦，需要买 OV/EV 代码签名证书；
- `-Trust` 把证书导入**当前用户**的「受信任的根证书颁发机构」，之后签名状态才是 `Valid`；
  换一台机器就要重新导入；用 `-Untrust <指纹>` 可以撤掉；
- 签名后 exe 的 SHA256 会变（这正是「已签名」的证据），发布前记得重新上传。

## 配置项（.env）

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `YOUTH_USERNAME` | 二选一 | 学工号 / GID（字母大写） |
| `YOUTH_PASSWORD` | 二选一 | 统一身份认证密码 |
| `YOUTH_TOKEN` | 可选 | 浏览器里的 `X-Access-Token`，填了就跳过登录 |
| `YOUTH_CAS_COOKIE` | 可选 | 统一身份认证会话 Cookie，作为登录兜底 |
| `SECONDCLASS_CREDENTIALS` | 否 | 本机凭据文件路径，默认 `~/.secondclass/credentials.json` |
| `SECONDCLASS_TOKEN_FILE` | 否 | 本机 token 文件路径，默认 `~/.secondclass/token.json` |
| `SECONDCLASS_NO_OPEN` | 否 | 设 `1` 时不自动拉起浏览器（远程终端/无界面环境），只打印配置页地址 |
| `SUNRUN_RUNS` | 否 | 阳光跑记录的本地 JSON 路径；填了就用文件，不再自动抓取 |
| `SUNRUN_AUTO` | 否 | 是否自动从智慧体测抓取阳光跑记录，默认 `1`（需要学号密码），设 `0` 关闭 |
| `PORT` | 否 | HTTP 端口，默认 `48231` |
| `API_TOKEN` | 否 | 设置后 `/api/*` 需要 `Authorization: Bearer <token>` |
| `CACHE_TTL_SECONDS` | 否 | 上游数据缓存，默认 `600` |
| `ACADEMIC_YEAR` | 否 | 目标学年 `2026-2027`；留空按 9 月 1 日自动推断 |
| `TOTAL_MODE` | 否 | `lifetime`（默认，历年已发放+在途）/ `active`（本学年已发放+在途）；都不含已报名未结束 |
| `VERIFY_PUBLICITY` | 否 | `1`（默认）逐个核对外公示名单；`0` 关闭核对、按项目有效学时估算，查询更快但可能多算 |
| `LOG_LEVEL` | 否 | `debug` / `info` / `warn` / `error` |
| `YOUTH_BASE_URL` | 否 | 站点根地址，默认 `https://young.ustc.edu.cn` |

> 安全提示：`.env` 已被 `.gitignore` 忽略。服务端只在内存里用密码换 token，
> 不写日志、不落盘；落盘的只有 token 缓存。

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 健康检查 |
| GET | `/api/v1/data` | **纯数据**：领域模型原样返回，不含 `text`/`lines`/`compact` 等展示字段 |
| GET | `/api/v1/summary` | 数据 + 现成展示文本（`?format=data` 等价于 `/api/v1/data`） |
| GET | `/api/v1/summary.txt` | 纯文本，直接就是上面那几行 |
| GET | `/api/v1/modules/:code` | 单模块，`:code` 用 `d/z/t/m/l` 或 `德/智/体/美/劳` |
| GET | `/api/v1/sunrun` | **阳光跑**：任务、逐次记录、折算结果与展示文本（`?refresh=1` 强制刷新） |
| POST | `/api/v1/refresh` | 强制刷新缓存 |

### `/api/v1/sunrun`

阳光跑也通过上面这些接口的 `modules[].extras` 给出（不单独取也行），但需要逐次记录时用它：

```bash
curl http://127.0.0.1:48231/api/v1/sunrun
```

```jsonc
{
  "ok": true,
  "task": { "id": "21", "name": "2026 秋季学期阳光跑", "startDate": "2026-09-14", "endDate": "2027-01-03" },
  "runs": [{ "date": "2026-12-04", "distanceKm": 3.3 }],
  "totals": { "runs": 34, "distanceKm": 78.5, "countedRuns": 4, "countedKm": 12.3 },
  "conversion": {
    "hours": 4, "remainderKm": 0.3, "kmToNextHour": 2.7,
    "freeRuns": 30, "kmPerHour": 3, "rule": "第 31 次起，每 3 km 记 1 体学时"
  },
  "text": "阳光跑折算 4学时+0.3km",
  "fetchedAt": "2026-12-08T10:00:00.000Z"
}
```

- 需要登录态（浏览器登录存下的 CAS Cookie，或 `--password` 模式）；没有时返回
  `409 sunrun_unavailable` 并给出提示；
- 上游异常返回 `502 sunrun_error`，`detail` 里带阶段（`oauth` / `token` / `record` 等）；
- 5 分钟内复用上次结果，避免轮询打平台。

想要“只有数据、不带任何格式”，用 `/api/v1/data`：

```bash
curl -H "Authorization: Bearer $API_TOKEN" \
     http://127.0.0.1:48231/api/v1/data
```

它返回的就是 `CreditSummary` 本身：

```jsonc
{
  "student": { "username": "PB…", "realname": "…" },
  "academicYear": "2026-2027",
  "generatedAt": "2026-12-07T06:00:00.000Z",
  "modules": [
    {
      "code": "d", "name": "德",
      "approvedThisYear": 12.5,
      "pending": 0,
      "enrolledOpen": 0,
      "approvedAllYears": 12.5,
      "total": 12.5,
      "pendingItems": [],
      "enrolledItems": []
    }
  ],
  "totals": { "approvedThisYear": 57.5, "pending": 11.5, "enrolledOpen": 1, "approvedAllYears": 57.5, "total": 69 },
  "warnings": []
}
```

```bash
curl http://127.0.0.1:48231/api/v1/summary.txt

curl -H "Authorization: Bearer $API_TOKEN" \
     "http://127.0.0.1:48231/api/v1/summary"
```

`/api/v1/summary` 的关键字段：

```jsonc
{
  "student": { "username": "PB21000000", "realname": "张三" },
  "academicYear": "2026-2027",
  "modules": [
    {
      "code": "d",
      "name": "德",
      "approvedThisYear": 10,   // 本学年已发放
      "pending": 3,             // 在途：公示中（已核实名单）+ 学时申请中（按有效学时估算）
      "enrolledOpen": 0,        // 已报名但未结束，仅提示，不计入 total
      "approvedAllYears": 18,   // 历年累计已发放
      "total": 21,              // 历年已发放 + 在途
      "pendingItems": [
        { "title": "校园歌手大赛", "hours": 3, "status": "学时公示中", "verifiedByPublicityList": true }
      ],
      "enrolledItems": []
    }
  ],
  "totals": {
    "approvedThisYear": 34.5,
    "pending": 6.5,
    "enrolledOpen": 3.5,
    "approvedAllYears": 60,
    "total": 66.5
  },
  "text": "德：本学年 10（+3）| 已报名但未结束 0 | 总 21\n…",
  "compact": "德10(+3) 智12.5(+2.5) 体6 美4 劳2(+1) 总66.5(含公示6.5)",
  "warnings": []
}
```

`warnings` 是数据可信度提示：某个接口不可用时（例如平台调整了字段，或某个公示项目的
名单读不到），核心学时照常返回，缺什么会在 `warnings` 里说明。

## 集成到其他项目

### 1. 任意客户端（HTTP）

```ts
// 服务部署在本机时用 127.0.0.1:48231，部署在别处就换成你的地址
// 建议客户端缓存 5~10 分钟，别每次打开页面都打服务端
const res = await fetch('http://127.0.0.1:48231/api/v1/data', {
  headers: { Authorization: `Bearer ${API_TOKEN}` }, // 未设置 API_TOKEN 时可省略
});
const data = await res.json();
console.log(data.totals.total);        // 只要数据，自己排版
```

移动端、桌面端都是同一个套路：`/api/v1/data` 只有数据，`/api/v1/summary` 附带
现成的 `text` / `compact`，`/api/v1/summary.txt` 连 JSON 都不用解析。

### 2. 当作 npm 依赖（同仓库的 Node 项目）

```bash
npm run build   # 产出 dist/
npm pack        # 或直接 "secondclass-plus": "file:../SecondClass+"
```

```ts
import { CreditService, loadConfig, formatSummaryText } from 'secondclass-plus';

const service = new CreditService({ config: loadConfig() });
const summary = await service.getSummary();
console.log(formatSummaryText(summary));
```

### 3. 塞进命令行提示符

```bash
# 打印一行紧凑版本（德10(+3) 智12.5(+2.5) … 总66.5(含公示6.5)）
node src/cli.ts summary --json | jq -r .compact
```

## 数据口径

注意：平台的学时是**项目级状态**驱动的，不是一条「学时记录」表。所以这里每一个数都能对应到
你实际参加的项目。

| 字段 | 含义 | 来源（均已实测） |
| --- | --- | --- |
| `approvedThisYear` | 本学年已发放学时 | `getModuleScoreAndHours` → `hours{d,z,t,m,l}` |
| `approvedAllYears` | 历年累计已发放 | `userScoreHours` → 各学年 `itemMap` 求和 |
| `pending` | 在途学时：公示中 / 追加公示（**已核实名单**）+ 学时申请中（按项目有效学时估算） | 我的报名 → 状态 30/31 → `listHours` 名单；状态 33 → `validHour` |
| `enrolledOpen` | 已报名、项目尚未结束的**预计**学时 | 我的报名 → 状态 26/28 且未到 `et` |
| `total` | `lifetime`（默认）：历年已发放 + 在途；`active`：本学年已发放 + 在途 | 见 `TOTAL_MODE` |

要点：

1. **`total` 不含「已报名但未结束」**。那部分只是提示，学时还没开始产生。
2. **`total` 含在途学时**，但总数行前面的数字只放「已发放」，在途放在括号里，
   与分模块行的 `本学年 61（+9）` 同一套写法（`总学时：60（+6.5）（已发放 60，本学年 34.5）`）。
3. **学时发放要经过两个阶段**：

   | 阶段 | 平台状态 | 平台已发学时是否包含 | 本项目处理 |
   | --- | --- | --- | --- |
   | 学时公示 | 30 / 31 | 否 | 查公示名单，名单里没有本人就不计 |
   | 学时申请中 | 33 | 否 | **计为在途**；此时平台没有公示名单，按项目有效学时估算 |
   | 学时审核通过 | 34 | **是**（已实测：平台数字里含 34） | 不重复计 |
   | 结项 | 40 | 是 | 不重复计 |

4. **公示中 ≠ 一定能拿**。平台按项目公示名单发放学时，没签到、作品未过审的人即便
   「报名了」也不在名单里。本项目会逐个项目查名单确认，见下一节。
5. **项目结束时间以平台 `et` 为准**，已过 `et` 的项目不再算「未结束」。
6. **学年按北京时间 9 月 1 日切分**，与服务器时区无关。要固定学年就设 `ACADEMIC_YEAR=2026-2027`。
7. **阳光跑的体学时单独算**，不进 `total`，见下一节。

## 阳光跑折算（体学时）

阳光跑不是二课项目，平台不会按学时统计它，所以本项目单独换算、单独显示，追加在「体」那一行末尾：

```
体：本学年 12（+2）| 已报名但未结束 0 | 总 14 | 阳光跑折算 3学时+1.25km
```

- **规则**：前 30 次跑步不计；从第 31 次（含）起，每累计 **3 km** 记 **1 个**体学时，
  不满 3 km 的余量保留（凑够再进一学时，所以会出现 `+1.25km`）；
- **次数不够就显示 0**：还没跑到 30 次时是 `| 阳光跑折算 0`，而不是整段消失——
  这样「体：本学年 0」有了解释；
- **有效性由平台判定**：只有同时满足任务配置（单次最少距离、每日次数上限、配速区间、
  上课期间限制等）的跑步才会出现在记录里，本项目直接采用接口返回的有效记录，不再自己判定；
- **不并入 `total`**：`总 14` 仍然只含平台认定部分，避免和学校口径混淆；
- **只读**：只查询记录，不打卡、不报名、不修改任何跑步数据。

### 数据来源

自动从智慧体测系统（`tc.ustc.edu.cn`）抓取，链路是：

1. 用统一身份认证账号建立 CAS 会话；
2. 走 CAS OAuth2 授权码（`client_id=ZHTZCSXT`）→ `/sunshine/login/ustc/loginRedirect` 换内部 code；
3. `POST /sunshine/login/getTokenByCode` 换 `SPE-TOKEN`（缓存到
   `~/.secondclass/sunrun-cache.json`，按 JWT `exp` 复用，过期自动重登）；
4. `POST /sunshine/h5/studentTask/listStudentTask` 取任务 →
   `POST /sunshine/h5/studentHome/getRunningRecord`（`period=3` 学期）取逐次记录。

只需要一次登录，**不需要保存密码**：

- 用 `npm run login` 时，浏览器登录成功后会**顺带走一次阳光跑 OAuth**，直接把 `SPE-TOKEN`
  存进 `~/.secondclass/sunrun-cache.json`（推荐，最稳——此刻浏览器里的会话一定有效）；
  同时也会保存统一身份认证的会话 Cookie 作为兼容路径；
- 或者用 `npm run login -- --password`：本机表单里填一次学号密码，程序自己登 CAS（只保存 token）；
- 都没有时不会自动抓取，`体` 行尾不显示折算（可用 `--sunrun <file>` 兜底）。

> **登录态很短**：阳光跑那边的登录信息在平台侧只有几小时到一天（远短于本项目的 7 天 token），
> 失效后 `sunrun` / `summary` 会明确提示“请重新登录”，重跑一次 `npm run login` 即可。

### 离线兜底

`SUNRUN_RUNS=<file>` 或 `--sunrun <file>` 用本地记录换算，格式很宽松
（`distanceKm` / `distance` / `km` / `mileage` 都认）：

```json
{ "runs": [{ "date": "2026-12-01 07:10:00", "distanceKm": 4.25 }] }
```

单独看换算结果（默认自动抓取，不需要先跑 summary）：

```bash
npm run sunrun
# 2026 秋季学期阳光跑（学期起止日期），总里程 78.5 km
# 阳光跑：有效 34 次，其中第 31 次起计入 4 次
# 计入里程：12.3 km（每 3 km 记 1 学时）
# 折算：4 学时，余 0.3 km（再跑 2.7 km 可多 1 学时）

npm run sunrun -- --runs runs.json   # 用本地文件
```

`SUNRUN_AUTO=0` 可以关掉自动抓取（例如只想用本地文件，或不想每次多花几秒）。

## 公示名单校验（为什么 `（+x）` 可信）

只看「项目状态 = 学时公示中」是不够的：一个项目可能 31 人报名、只有 8 人进公示名单。
本项目对每个公示中项目再查一次名单：

```
GET /item/summary/listHours?itemId=<项目>&userCode=<学号>&pageNo=1&pageSize=1
→ records[0].hours 就是我在该项目上的公示学时
```

- **支持按 `userCode` 过滤**，所以每个项目只要 1 次请求，不用翻页（134 人的大项目也是 1 次）；
- 命中 → 计入 `pending`，学时取名单里的 `hours`（没有则回退 `customHours`）；
- 未命中 → **不计入**，并在 `warnings` 里点名是哪些项目；
- 接口不可用 → 退回按项目有效学时估算，`verifiedByPublicityList` 为 `false`，便于调用方自行判断。

实测样例（同一门课，报名 11 人、公示名单 8 人）：未进名单的同学不会凭空多出学时。

## 登录与排错

登录有两种方式，按 `YOUTH_TOKEN` → 统一身份认证（CAS）的顺序尝试。

**账号密码登录已实测可用**，走的是学校和平台真实的那条链路：

```
GET  id.ustc.edu.cn/cas/login?service=…      取 #login-croypto 与 #login-page-flowkey
POST id.ustc.edu.cn/cas/login                密码 AES-128-ECB(croypto) 后表单提交 → 302 带 ticket
GET  young.ustc.edu.cn/…?ticket=ST-xxx       建立平台会话
GET  …/cas/client/checkSsoLogin?ticket&service → { token, userInfo }
```

其中两个细节很容易踩坑，代码里已处理：密码必须用登录页下发的 `croypto` 做
AES-128-ECB/PKCS7 再 Base64；换 token 的接口是 **GET + query**，用 POST 会返回
「请求不支持或者没有权限」。

**备选：直接用 token**，适合排障或不想让服务保存密码的场景：

1. 浏览器登录 <https://young.ustc.edu.cn>；
2. 开发者工具 → Network，随便点一个请求，复制请求头 `X-Access-Token`；
3. 填到 `.env` 的 `YOUTH_TOKEN`，跑 `npm run summary`。

拿到 token 后会缓存 6 天（平台侧约 7 天过期），期间不会重复登录。
如果报错，先跑：

```bash
npm run probe    # 抓取各接口原始响应，存到 .secondclass/probe-*.json
```

### 项目状态码对照

平台的「学时公示」是**项目级状态**，页面不展示它，但它决定你有没有「在路上」的学时：

| itemStatus | 含义 | SecondClass+ 归类 |
| --- | --- | --- |
| 26 / 28 | 报名中 / 报名已结束 | 已报名但未结束（项目还没结束才算） |
| 30 | 学时公示中 | 公示中学时 → `（+x）`（查名单核对） |
| 33 | 学时申请中 | 没有公示名单，按项目有效学时 → `（+x）` |
| 31 | 追加学时公示 | 追加公示学时 → `（+x）` |
| 32 | 公示已结束 | 已计入 |
| 33 / 34 | 学时申请中 / 审核通过 | 已计入 |
| 40 | 结项 | 已计入 |
| -3 | 异常结项 | 忽略 |

## 目录结构

```
src/
  cli.ts            命令行：summary / serve / probe / logout
  config.ts         .env → 强类型配置，启动即校验
  env.ts            零第三方依赖的 .env 解析
  service.ts        登录 + 抓取 + 归类 + 缓存（服务端）
  demo.ts           演示数据（无凭据也能跑通）
  core/
    classify.ts     纯逻辑：状态归类、时间解析、公示名单判定（两端共用）
  collector/
    index.ts        WebView 注入版采集器（不需要密码/服务器）
  http/
    client.ts       Cookie 感知的 HTTP 客户端（手动跟随 CAS 重定向）
    cookie-jar.ts   最小 Cookie Jar
  auth/
    index.ts        会话管理：token / CAS，带磁盘缓存
    cas.ts          统一身份认证登录（AES 密码加密 + 票据换 token）
  youth/
    endpoints.ts    平台接口清单与项目状态字典
    client.ts       API 客户端：鉴权头、响应解包、token 失效识别
  model/
    credits.ts      领域模型与展示格式（纯函数，好测）
  api/
    server.ts       node:http 路由，零第三方依赖
  setup/
    browser-login.ts  用本机 Edge/Chrome 登录并取回 token（CDP，零第三方依赖）
    terminal-login.ts 终端输入学号密码登录（exe 默认方式，只存 token）
    state-dir.ts      状态目录定位与回退（~/.secondclass 等）
    token-store.ts    token 本地存储与过期判定
    credentials.ts    账号密码兜底存储
    page.ts           本机表单页（--password 模式）
    open-browser.ts   调起系统浏览器
dist/
  young-collector.js 注入脚本产物（已入库，直接给 App 用）
scripts/
  collector-bundle.mjs  tsc 产物 → 单文件 IIFE
  smoke-collector.mjs   在 Node 里模拟 WebView 跑一遍注入脚本
  smoke-browser-login.mjs  验证「浏览器 → CDP → 取 token」链路（不需要账号）
  smoke-setup.mjs       验证本机表单配置流程
  publish-gitlab.mjs    把 exe 传到 GitLab Package Registry（无 CI 时手动发布）
  sign-exe.ps1          给 exe 做 Authenticode 签名（自签名或 .pfx）
test/
  credits.test.ts     展示格式与合计口径
  platform.test.ts    状态归类、时间解析、CAS 密码加密
  collector.test.ts   token 识别、未登录降级
INTEGRATION.md        三种接入方式与 ArkTS 示例
```

## 开发

```bash
npm run typecheck        # 服务端 + 采集器两套类型检查
npm test                 # node:test
npm run demo             # 用演示数据看输出
npm run build:collector  # 重新生成 dist/young-collector.js
npm run check:collector  # 校验入库的注入脚本与源码是否一致（不写入工作区）
npm run smoke:collector  # 用本地 token 模拟 WebView 跑一遍注入脚本
npm run smoke:browser    # 自检「浏览器 → CDP → 取 token」链路（不需要账号）
npm run smoke:setup      # 自检本机表单配置流程（会真登录一次）
```

项目没有任何第三方**运行时**依赖（只用 Node 内置模块，需要 Node.js ≥ 22.18），devDependencies 只有 `typescript`
和 `@types/node`，方便别人 fork 后直接改。

### 把 exe 补传到 GitLab（无 CI 时手动发布）

GitHub 那边推 tag 会自动出包并附到 Release；GitLab（`git.ustc.edu.cn`）没有 CI，用脚本手动传：

```powershell
$env:GITLAB_TOKEN = "<Personal Access Token，需要 api 权限>"
node scripts/publish-gitlab.mjs --version 0.3.0-preview
```

它会把 `dist/secondclass-plus.exe` 传到项目的 **Package Registry**，并尝试把下载链接挂到
同名 Release（`v0.3.0-preview`）。常用选项：

| 选项 | 作用 |
| --- | --- |
| `--no-link` | 只上传，不改 Release |
| `--no-upload` | 跳过上传，只把已有包的链接挂到 Release |
| `--tag <tag>` | 指定 Release tag，默认 `v<version>` |
| `--file <path>` | 换文件上传，可重复 |
| `--base <url>` | 换 GitLab 地址，默认 `https://git.ustc.edu.cn` |

上传后的下载地址形如
`https://git.ustc.edu.cn/api/v4/projects/<项目 id>/packages/generic/secondclass-plus/<版本>/secondclass-plus.exe`，
也可以在 GitLab 页面 **Deploy → Package Registry** 里直接下载。

等价的 `curl`（注意项目路径里的 `/` 要写成 `%2F`）：

```powershell
curl.exe --header "PRIVATE-TOKEN: $env:GITLAB_TOKEN" `
  --upload-file "dist\secondclass-plus.exe" `
  "https://git.ustc.edu.cn/api/v4/projects/epicethy%2Fsecondclass-plus/packages/generic/secondclass-plus/0.3.0-preview/secondclass-plus.exe"
```

## 规划

- **阳光跑 → 体学时**（可行性较高）：按学校规则把阳光跑里程折算成体学时，作为「体」的独立字段展示，
  不并入平台认定学时。前提是能定位到数据源；同类项目已用同一个统一身份认证账号实现过。
- **志愿汇 → 劳学时**（可行性低）：志愿汇账号体系独立，若无法 CAS 打通就只能让用户单独提供凭据，
  与本项目「密码不经过程序」的前提冲突，暂不做。

详见 [ROADMAP.md](ROADMAP.md)。

## 已知限制

- **只读**：不报名、不提交、不做任何写操作，出错也不会影响你的二课记录。
- **token 只有 7 天**：登录一次能用约 7 天，过期后重新登录（不会自动弹窗）。
- **浏览器自动登录在部分 Windows 上会崩**：用临时配置拉起 Edge 再通过 CDP 读 token 时，
  Edge 可能直接崩溃（`0x80000003`）。源码版（Node）实测可用；**编译版 exe 用终端登录**
  （密码显示为 `*`，只保存 token）。源码版遇到崩溃时同样用终端登录即可。
- **首次查询略慢**：需要为每个报名项目补一次项目详情，再为每个公示中项目查一次公示名单
  （并发 6，项目与名单各缓存 30 分钟，整体结果缓存 `CACHE_TTL_SECONDS` 默认 10 分钟）。
- **依赖平台内部接口**：平台改版时可能失效，用 `npm run probe` 抓原始响应即可定位。
- **一人一实例**：设计上服务一个账号（本地/自建），没有多租户隔离。

## 许可与使用边界

MIT。接口路径与状态码来自对平台前端的公开分析。

本项目只做**只读**访问：不报名、不签到、不提交任何内容；默认每 10 分钟缓存一次结果，
项目详情与公示名单另有 30 分钟缓存。请遵守：

- **只读本人数据**：凭据只用于登录你自己，不要拿它去查别人的学时；
- **不要批量抓取或高频轮询**：脚本化地循环请求只会拖慢平台，也容易让你的账号被风控；
- **不要用于刷学时**：本项目不替你完成任何二课任务。

因违反上述边界造成的后果由使用者自行承担。

