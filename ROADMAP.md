# 规划 / Roadmap

## 已完成（v0.1.0）

- 完整学时口径：本学年已发放 + `学时公示中` / `追加学时公示`（并核对公示名单里有没有本人）+ `已报名但未结束`
- 三种取数方式：命令行、本机 HTTP API（`/api/v1/data` 纯 JSON 等）、WebView 注入脚本（无需密码与服务器）
- 登录：用本机浏览器打开学校页面取 token（密码不经过程序）；`--password` 本机表单兜底
- 测试 42 个用例，CI：ubuntu / windows × Node 22.18 / 24，含 UTC 时区复跑与注入脚本产物一致性检查

## 计划中

### 1. 阳光跑 → 体学时（进行中）

把校园阳光跑的里程/次数按学校规则折算成体学时，和平台认定的体学时并列展示。

**已完成**

- 换算规则（前 30 次不计；第 31 次起每 3 km 记 1 学时，余量保留）：
  `src/sunrun/convert.ts`，含 10 个单测（含浮点、乱序、无效距离、规则可调）；
- 展示：`体：本学年 12（+2）| 已报名但未结束 0 | 总 14 | 阳光跑折算 3学时+1.25km`，
  折算值**不进 `total`**；
- **自动抓取已打通**（`src/sunrun/client.ts`）：
  1. 用统一身份认证账号建立 CAS 会话；
  2. 走 CAS OAuth2 授权码（`client_id=ZHTZCSXT`）→ `/sunshine/login/ustc/loginRedirect` 换内部 code；
  3. `POST /sunshine/login/getTokenByCode` 换 `SPE-TOKEN`（缓存到 `.secondclass/sunrun-cache.json`，按 JWT exp 复用）；
  4. `POST /sunshine/h5/studentTask/listStudentTask` → `POST /sunshine/h5/studentHome/getRunningRecord`（`period=3` 学期）
     拿逐次记录（月分组里的 `recordItems`：date + distance）；
- 离线兜底：`SUNRUN_RUNS` 或 `--sunrun <file>`；`npm run sunrun` 默认自动抓取。

**待办**

1. 视需要提供 `GET /api/v1/sunrun` 单独出口（目前只在 summary 的 `extras` 里）。

说明：跑步记录的有效性（单次最少距离、每日次数上限、配速区间、上课期间限制）由
平台在返回记录时已经筛过，本项目直接采用接口返回的有效记录，不再自行判定。

**风险**：规则可能每学期调整；接口未公开，改版需重新侦察；`SPE-TOKEN` 有效期较短，
失效时会自动重登一次（多花几秒）。

### 3. 免 Node 运行（单文件可执行程序）—— 已打通

用 Bun 把 CLI + HTTP 服务编译成一个可执行文件，目标机器无需安装 Node：

```bash
npm install -g bun
npm run build:exe     # → dist/secondclass-plus.exe（Windows x64，约 110 MB）
```

**已实测**（2026-12-11，Bun 1.4.5）：

- `summary` / `sunrun` / `serve` 正常，`GET /health`、`/api/v1/sunrun` 返回一致；
- `login` 能拉起本机 Edge（说明 `node:child_process` 与 CDP 在编译产物里也可用）；
- 体积 110 MB 主要来自内置运行时，换来零依赖。

**两个产物**

| 命令 | 入口 | 命令面 |
| --- | --- | --- |
| `npm run build:exe` | `src/quick.ts` | 只有 `login` / `summary`，双击出两行菜单 |
| `npm run build:exe:full` | `src/cli.ts` | 与源码版一致（serve / sunrun / probe / logout） |

**已做**

1. Release 工作流（`.github/workflows/release.yml`）：打 `v*` tag 时构建 Windows/Linux
   可执行文件，冒烟通过后附到 Release。

**待办**

1. macOS 产物（`--target=bun-darwin-arm64`）需要真机验证；
2. 如果想再省体积，可把 quick 入口做成不依赖 cli.ts 的独立实现（当前两者体积相同，
   主要都是运行时）。

### 4. 志愿汇 → 劳学时（可行性：低，可能永远不做）

- 志愿汇是独立的全国志愿服务信息系统，账号体系与学校统一身份认证不同；
- 如果无法用 CAS 单点登录，就必须让用户单独提供志愿汇凭据——这与本项目
  「密码不离开设备、不经过程序」的设计前提冲突，不做；
- 折中方案（如果以后确实需要）：不自动化，由用户自己提供志愿汇出具的时长证明，
  本项目只提供手工录入并累加展示的接口，明确标注来源为「手工录入」。
- **结论**：暂不实现，除非出现 CAS 打通或公开可用的查询接口。

## 不建议做的方向

- 自动报名、签到、刷学时（违反平台规则，也违背本项目的只读定位）；
- 高频轮询或批量抓取（会拖慢平台，也容易触发风控）；
- 把密码上传到任何服务器。
