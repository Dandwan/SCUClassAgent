# SCUClassAgent · 川大选课工具

> **还没选好课？选课工具来助你！**
> 3 分钟搞定预选，帮你更直观地选择课程。

四川大学统一选课辅助工具——把登录、课表、课程筛选、模拟课表、教师评价与 AI 助手装进一个浏览器界面，也可以作为桌面托盘应用常驻后台。

## 界面一览

![登录](docs/assets/screenshots/登陆.png)

![概览](docs/assets/screenshots/概览.png)

## 功能亮点

### 🎯 挑选心仪的课程

更直观的选课界面：上课时间、地点、选中概率，一目了然。

![选课页面](docs/assets/screenshots/选课页面.png)

### 🔍 更多的排序和筛选项

更多的排序和筛选项，帮您排除不可选的课程。

![筛选](docs/assets/screenshots/筛选.png)

### ⭐ 一键查看评分评价

课程卡片直接展示教师评分，点开即可查看课程与教师评价。

> 数据来源选课通。不保证数据准确，不反映实际情况，不代表个人观点，仅供参考。

![评分](docs/assets/screenshots/评分.png)

![评论](docs/assets/screenshots/评论.png)

### 🧩 先比对，再确认

把选中的课程放入模拟课表，先比对当前课表与备选方案，再决定是否选课。

![模拟课表](docs/assets/screenshots/模拟课标.png)

### 📊 看一看，每周的数据

按天、按节次查看课时、压力与满课概率，直观对比每周安排的风险。

![数据](docs/assets/screenshots/数据.png)

### 🤖 不想自己选？AI 大人，启动！

让 AI 按照你的要求选择课程。

**AI 不会动你的真实选课，只会填入模拟课表，供君审阅！**

![AI 选课](docs/assets/screenshots/AI选课.png)

## 开源与下载

- **GitHub**：[Dandwan/SCUClassAgent](https://github.com/Dandwan/SCUClassAgent)
- **可执行文件**：私聊发送

## 更多说明

### 遇到 Bug？工具无法启动 / 功能用不了？

本工具开发时间长达 2.5 天，不能说是尽善尽美，只能说是漏洞百出。如遇 Bug，欢迎在下方评论，或者麻烦在 GitHub 提出 Issue。如有问题，我会尽快回复。

### 中签概率、选课信息准确吗？

不保证一定准确。选课工具可能会漏掉一些本来可选的课程，选课人数的刷新也不保证一定实时准确。建议一定要去教务系统亲自核实。

### 工具提示选课提交成功，是不是就已经帮我选好课了？

**不是！** 请务必去教务系统核实，以免出现任何意外情况！

### 为什么 AI 选课功能要求我填写 API？API 在哪获取？

开发者本人是琼硅，大模型太贵了，没办法提供给所有人用。有关大模型 API 的问题，请求助于豆包、大肥鱼。

---

## 技术栈

| 层级 | 技术 |
|------|------|
| 服务端 | Node.js 22 + TypeScript + Fastify |
| 前端 | React 19 + TypeScript + Vite |
| 桌面壳 | Electron（托盘常驻，右键打开 WebUI / 退出） |
| 校验与抓取 | zod + cheerio + undici |
| 数据层 | JSON / JSONL 文件（用户目录），无数据库 |
| 测试 | Vitest |

## 目录结构

```
.
├── package.json                 # npm workspaces 与统一脚本
├── package-lock.json
├── tsconfig.base.json
├── frontend/                    # React 前端（Vite）
│   └── src/
│       ├── api/client.ts        # API 客户端
│       ├── hooks/               # React Query hooks
│       ├── pages/               # 页面组件
│       └── components/          # 公共组件
├── server/                      # TypeScript 服务端
│   ├── src/
│   │   ├── app.ts               # 路由装配、静态资源与透明代理
│   │   ├── config.ts            # 环境变量与默认值
│   │   ├── proxy/               # 教务会话、Cookie 与反向代理
│   │   ├── scraper/             # 课程/课表抓取解析
│   │   ├── plans/               # 模拟课表、分析、优化、版本
│   │   ├── ratings/             # 教师评价库
│   │   ├── ai/                  # Agent、上游配置与 Fernet 加密
│   │   └── routers/             # HTTP 路由
│   └── tests/                   # Vitest 测试与 fixtures
├── desktop/                     # Electron 托盘壳与打包配置
│   ├── src/main.ts
│   ├── assets/                  # 托盘与安装包图标
│   └── electron-builder.yml
├── docs/                        # 文档、截图与开发状态
│   └── assets/screenshots/
├── others/                      # 独立小工具（如 teacher-rating，保留各自 git 仓库）
└── README.md
```

## 快速开始

### 环境要求

- Node.js 22+
- 四川大学教务系统账号
- Linux 托盘需要 `libayatana-appindicator`

### 安装与开发

```bash
npm install

npm run dev:server     # Fastify 服务，默认 http://127.0.0.1:8000
npm run dev:frontend   # Vite 开发服务器 http://localhost:3456，/api 代理到 8000
npm run dev:desktop    # 构建后启动 Electron 托盘壳（内嵌服务）
```

### 检查与构建

```bash
npm test               # server Vitest
npm run typecheck      # server + desktop 的 tsc --noEmit
npm run build          # 构建 server、frontend、desktop
cd frontend && npm run lint
```

### 打包

```bash
npm run dist           # 构建并把前端/服务端产物复制到桌面壳后调用 electron-builder
```

- 目标：Windows NSIS、macOS dmg/zip、Linux AppImage/deb。
- 各平台产物需在对应系统构建：macOS 产物只能在 macOS 构建；Windows NSIS 在 Linux 构建可能需要 wine。
- 桌面壳常驻托盘：右键菜单「打开 WebUI」用系统默认浏览器打开本机地址，「退出」先关闭服务再退出。macOS 运行时隐藏 Dock 图标。

## 功能清单

- 教务系统反向代理登录（原生登录页渲染与提交）
- 可选课程浏览、筛选、详情与余量刷新
- 我的课表（周视图）与真实课表获取
- 模拟课表：CRUD、课程项增删改、指标、蒙特卡洛分析、周序列、优化、版本历史与回滚
- 一键选课（预检 + 批量执行）
- 教师评价库：zip 导入、启停、教师/课程搜索、详情、批量解析
- AI 助手：OpenAI 兼容上游、工具调用、模拟课表操作、教师评价查询
- 抢课任务：开始/停止/状态、列表与验证码交互
- 局域网访问开关（默认关闭）

## 配置

通过环境变量配置（未设置的项使用内置默认值）：

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `JW_BASE_URL` | `http://zhjw.scu.edu.cn` | 教务系统基地址 |
| `PLAN_CODE` | `2026-2027-1-1` | 学期代码 |
| `HOST` | `127.0.0.1` | 服务监听地址（默认仅本机） |
| `PORT` | `8000` | 服务监听端口 |
| `PROXY_TIMEOUT` | `30` | 代理请求超时（秒） |
| `MAX_REDIRECTS` | `10` | 最大重定向次数 |
| `SCRAPER_INTERVAL` | `0.5` | 抓取最小间隔（秒） |
| `SESSION_IDLE_MINUTES` | `30` | 教务会话闲置清理（分钟） |
| `CACHE_TTL` | `300` | 课程缓存有效期（秒） |
| `SESSION_SECRET` | 进程内随机 | 会话 cookie 签名密钥 |
| `DEBUG` | `false` | 调试日志 |
| `PLAN_STORE_DIR` | `~/.cache/scu-course-tool/plans` | 模拟课表存储目录 |
| `PLAN_ANALYSIS_ITERATIONS` | `1000` | 分析蒙特卡洛迭代次数 |
| `PLAN_VERSION_LIMIT` | `50` | 计划版本上限 |
| `COURSE_CACHE_DIR` | `~/.cache/scu-course-tool/courses` | 课程缓存目录 |
| `AI_CONFIG_DIR` | `~/.config/scu-course-tool` | AI 配置目录 |
| `AI_MASTER_KEY_PATH` | `$AI_CONFIG_DIR/ai_master.key` | Fernet 主密钥 |
| `AI_PROVIDERS_FILE` | `$AI_CONFIG_DIR/ai_providers.json` | AI 上游配置 |
| `AI_SYSTEM_PROMPT` | 内置 | 覆盖系统提示词 |
| `RATINGS_DIR` | `~/.config/scu-course-tool/ratings` | 教师评价数据目录 |
| `RATINGS_MAX_ZIP_MB` | `50` | 评价数据 zip 大小上限 |
| `APP_SETTINGS_FILE` | `~/.config/scu-course-tool/app.json` | 应用设置（如局域网开关） |

## 运行数据与升级说明

- 模拟课表、教师评价库、AI 上游配置与 Fernet 主密钥沿用原路径与原格式，升级后可直接继续使用。
- 旧版登录态 `~/.cache/scu-course-tool/sessions/*.pkl` 不再读取（也不会被删除）；升级后需要重新登录一次。
- 所有运行数据都写在用户 cache/config 目录，不写入项目或安装目录。

## 局域网访问

服务默认仅监听 `127.0.0.1`。设置页「网络访问」页签可开启「允许局域网访问」，服务会在同一端口切换为 `0.0.0.0`；切换失败会回滚并提示。开启后同网段设备可用本机局域网 IP 访问，请仅在可信网络下使用。

## 已知限制

- 教务系统使用 Cookie 认证，无公开 API 文档，解析规则可能随教务页面调整。
- 抢课与选课能力依赖教务系统实际返回；AI 助手只操作模拟课表，不执行真实选课提交。
- macOS/Windows 安装包需要在对应平台构建与签名。
