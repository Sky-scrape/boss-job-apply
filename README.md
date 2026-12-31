# boss-job-apply

一个用于 **BOSS直聘（zhipin.com）** 批量投递的跨平台 AI Agent Skill（零第三方 npm 依赖，基于 Node.js 原生 `WebSocket` CDP + `node:sqlite`）：在用户真实登录的浏览器中完成岗位搜索、完整 JD 预筛、批量发起沟通、会话列表接口核验、个性化招呼语生成与发送，以及全生命周期防重与风控止损。

## 运行流程总览

![BOSS直聘 智能投递助手运行流程](assets/workflow.jpg)

## 核心特性

- **零第三方依赖 & 跨平台**：仅需 Node.js >= 22.5，支持 Windows / macOS / Linux，可自动探测并拉起 Microsoft Edge 或 Google Chrome 调试会话。
- **SQLite 单库状态机（`state/boss.db`）**：统一追踪 `discovered → applied → verified → intro_queued → intro_sent` 与 `skipped / rejected / intro_failed` 状态，彻底杜绝重复投递和重复发招呼语。
- **单轮遍历 + 投前 JD 过滤**：每个关键词单次导航并支持自动滚动加载，当场抓取完整 JD 与招聘者姓名，先过滤再点击“立即沟通”。
- **接口级真实送达核验**：通过监听 `/wapi/zprelation/friend/getGeekFriendList.json` 确认实际进入会话列表的岗位 ID，而不是盲信前端按钮提示。
- **工业级防风控保护**：安全水位提前止损（默认 `145/150`）、随机抖动延迟、周期长休、连续失败指数退避与熔断器（Circuit Breaker），以及滑块/登录态/每日上限实时拦截。
- **后台静默发消息 & 送信去重**：`launch` 关闭窗口遮挡降频并在 `send-intros` 期间启用 CDP 焦点模拟，浏览器可放在其他窗口后运行（不最小化且 BOSS 为当前标签页即可）；不会抢系统焦点，触发 `CHAT_HIDDEN` 时直接暂停且不消耗重试次数；发送前检查当前会话历史并自动跳过已发相同文案（`SKIP_ALREADY_IN_CHAT`）。
- **隐私与仓库隔离**：个人配置、简历证据与数据库全部存放在被 `.gitignore` 忽略的 `state/` 目录（支持环境变量 `BOSS_SKILL_STATE_DIR` 外置），内置 `lint-repo` 防泄露扫描与离线单元测试。

## 环境要求

- Node.js `>= 22.5.0`（使用了内置 `node:sqlite` 与原生 `WebSocket`/`fetch`）
- Microsoft Edge 或 Google Chrome（需在受控窗口内自行扫码/登录 BOSS 直聘）

## 安装方式

### 方式 A：作为 AI Agent Skill 安装（推荐）

克隆到你使用的 Agent 技能目录（如 `~/.agents/skills/`、`~/.claude/skills/` 或工作区 `.cursor/skills/`）：

```bash
git clone https://github.com/Sky-scrape/boss-job-apply ~/.agents/skills/boss-job-apply
```

安装后，直接向你的 AI Agent 上传简历并说：
> “用 boss-job-apply 帮我初始化上海的数据分析实习投递配置，先 dry-run 试跑 10 个岗位。”

### 方式 B：作为独立 CLI 使用

```bash
git clone https://github.com/Sky-scrape/boss-job-apply
cd boss-job-apply
# 可选：全局链接 boss-job-apply 命令
npm link
```

## 快速开始

### 1. 初始化个人配置与简历证据

首次初始化时，先让用户**上传简历文件**（PDF / Word / Markdown / 纯文本），由 AI 读取正文、剥离手机号/邮箱/身份证等 PII 后填入 `state/profile.json`（扫描件无文字层时改为让用户粘贴文本）。简历中缺失的必备信息（目标城市、求职类型、目标岗位、毕业时间/经验等）再针对缺口向用户提问；简历里的技能与量化成果也会用于后续生成岗位定制开场白。

根据求职阶段选择预设模板（`intern` 实习 / `campus` 校招 / `experienced` 社招），并必须明确指定目标城市和搜索关键词（`init` 不会使用默认城市或示例搜索词）：

```bash
node scripts/boss_cli.mjs init --preset intern --city "<目标城市>" --queries "<岗位关键词1>,<岗位关键词2>"
```

- `--preset`、`--city`、`--queries` 均为必填；城市不在内置映射表中时需额外传 `--city-code <BOSS城市码>`，未知城市会直接报错而不会回退到北京。
- `init` 会根据 `--queries` 自动派生 `target_role_families` 并清空模板原有的 `positive_title_keywords`，避免误筛非模板岗位方向。

该命令会在 `state/` 下生成：
- `state/preferences.json`：城市、搜索词、正负向关键词、JD 排除词、批大小与安全日限额。
- `state/profile.json`：脱敏简历证据（不含手机号/邮箱），由上传的简历提取，用于生成岗位定制介绍。

然后运行离线体检确认配置格式和浏览器可执行文件（若 `profile.json` 含手机号、邮箱或身份证等 PII 会硬报错拦截）：

```bash
node scripts/boss_cli.mjs doctor --offline
```

### 2. 启动受控浏览器并登录

```bash
node scripts/boss_cli.mjs launch
```

在弹出的独立浏览器窗口中完成 BOSS 直聘登录，然后检查连接状态：

```bash
node scripts/boss_cli.mjs doctor
```

### 3. 完整投递工作流

```bash
# 1) 试跑选岗（不点击立即沟通，抓取完整 JD 写入 state/last-batch.json）
node scripts/boss_cli.mjs apply --limit 10 --dry-run

# 2) 批量发起沟通（默认读取 preferences.batch_size）
node scripts/boss_cli.mjs apply --limit 20

# 3) 核验实际进入会话列表的岗位，导出 state/confirmed-batch.json
node scripts/boss_cli.mjs verify --batch state/last-batch.json

# 4) 根据 confirmed-batch.json 与 profile.json 生成 state/intro-messages.json 后发送定制介绍
#    浏览器不要最小化且保持 BOSS 为当前标签页即可在后台静默发送；发送前会自动跳过已发相同文案
node scripts/boss_cli.mjs send-intros --messages state/intro-messages.json --dry-run
node scripts/boss_cli.mjs send-intros --messages state/intro-messages.json
# 仅补发历史 pending 队列（也可配合 --include-pending 一并处理）：
node scripts/boss_cli.mjs send-intros --pending-only

# 5) 可选：扫描聊天列表，汇总 HR 约面试/要简历会话并同步拒信为 rejected
node scripts/boss_cli.mjs inbox --sync-rejections

# 6) 随时查看状态汇总、导出投递记录（CSV/JSON）或查看帮助
node scripts/boss_cli.mjs status
node scripts/boss_cli.mjs export --format csv
node scripts/boss_cli.mjs --help
```

Windows 用户也可继续使用 `scripts/` 下的兼容封装（`doctor.ps1`、`apply_dynamic.ps1`、`verify_delivered.ps1`、`send_intro_messages.ps1`）。

## 简历模板下载

仓库内置了一份简洁的单页通用中文简历模板（Word `.docx` 格式，仅含占位符），可直接下载后使用 Microsoft Word / WPS 编辑（右键证件照占位框 →「更改图片」即可替换头像）：

- **直接下载**：[resume-template.docx](https://github.com/Sky-scrape/boss-job-apply/raw/main/templates/resume-template.docx)
- **查看文件**：[templates/resume-template.docx](templates/resume-template.docx)
- **包含模块**：基本信息与证件照框、教育经历、实习经历、项目经历、科研经历、个人技能

## 目录结构

```text
boss-job-apply/
├── SKILL.md                      # Agent 技能指令入口
├── README.md
├── package.json
├── LICENSE
├── .gitignore                    # 默认忽略 state/ 与本地数据库
├── .github/
│   └── workflows/
│       └── ci.yml                # GitHub Actions CI（ubuntu/windows 自动跑测试与 lint-repo）
├── assets/
│   └── workflow.jpg              # 项目运行流程图
├── templates/                    # 通用配置预设与简历模板（无个人隐私）
│   ├── preferences.intern.json
│   ├── preferences.campus.json
│   ├── preferences.experienced.json
│   ├── profile.example.json
│   └── resume-template.docx      # 单页通用中文简历模板（Word）
├── references/
│   ├── boss-workflow.md          # CDP 调试、DOM 选择器与排障说明
│   ├── job-matching.md           # 匹配与过滤规则说明
│   └── hr-intro.md               # 80–140 字定制介绍规范
├── scripts/
│   ├── boss_cli.mjs              # 跨平台主 CLI
│   ├── lib/
│   │   ├── boss.mjs              # 搜索、JD 解析、筛选、聊天发送逻辑
│   │   ├── cdp.mjs               # 原生 WebSocket CDP 客户端与浏览器探测
│   │   └── store.mjs             # SQLite 状态机、配置校验与城市码映射
│   ├── doctor.ps1                # Windows PowerShell 封装
│   ├── apply_dynamic.ps1
│   ├── verify_delivered.ps1
│   └── send_intro_messages.ps1
└── tests/                        # 离线 Fixture 契约测试与单元测试
    ├── fixtures/
    └── boss.test.mjs
```

## 开发与自检

```bash
# 运行离线单元测试与 DOM/API Fixture 契约测试
npm test

# 扫描公开文件是否误含用户路径、手机号或邮箱
npm run lint-repo
```

## 常用配置说明（`state/preferences.json`）

| 字段 | 含义 |
| --- | --- |
| `browser` | 浏览器偏好：`auto`（自动识别 Edge/Chrome）、`edge` 或 `chrome` |
| `city` / `city_code` | 目标城市名与代码；内置城市名自动映射 `city_code`，其他城市需显式提供 `city_code` |
| `job_type` / `title_must_contain` | 岗位类型（`实习` / `校招` / `社招`）与标题强制包含词（非实习建议留空） |
| `exclude_masters_only` | 是否排除卡片要求硕士且未提本科的岗位（仅本科生建议设 `true`） |
| `enable_intern_flags` | 当 `job_type` 为 `实习` 时是否标注 `5_days_per_week`、`6_months_commitment` |
| `queries` | 搜索关键词列表 |
| `positive_title_keywords` / `negative_title_keywords` | 标题正向命中词与负向排除词 |
| `negative_jd_keywords` | 投前根据完整 JD 正文触发的硬过滤词 |
| `skip_companies` | 不投递的公司名单 |
| `allow_same_company_different_roles` | 是否允许同公司不同岗位投递（用于公司级去重控制） |
| `target_role_families` | 目标岗位族（`init` 根据 `--queries` 自动派生） |
| `max_intro_retries` | 招呼语非环境类失败最大重试次数（默认 `3`，超限转入 `intro_failed`） |
| `batch_size` / `roles_per_query` | 每批数量与每个搜索词最多选取数量 |
| `daily_limit` / `safe_daily_limit` | 平台日上限（默认 150）与提前止损水位（默认 145） |
| `circuit_breaker_threshold` | 连续失败达到该次数后自动熔断暂停（默认 5） |

## 免责与合规声明

- 本项目仅用于个人求职效率辅助与学习交流，**不保存密码或 Cookie，不绕过验证码、滑块或任何平台风控**。
- 请合理控制投递频率，遵守目标招聘平台的服务条款与社区规范，禁止用于商业化群发或高频滥用。
- 使用本项目产生的一切账号状态变化与合规责任均由使用者自行承担。
