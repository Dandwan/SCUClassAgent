# server/src/config.ts

## 功能

唯一配置入口，逐项对齐原 Python `backend/config.py` 的环境变量、默认值与 JSON 型环境变量解析，并新增 Node/Electron 运行所需路径。`loadSettings(env = process.env)` 可注入环境对象，返回独立的配置对象；`settings` 为进程级单例。

覆盖范围：

- 教务：`JW_BASE_URL`、域名白名单（固定数组）、`PLAN_CODE`；
- 服务：`HOST`（默认 `127.0.0.1`，原 Python 为 `0.0.0.0`）、`PORT`（8000）、CORS 列表、`PROXY_TIMEOUT`、`MAX_REDIRECTS`、`SCRAPER_INTERVAL`、`SESSION_IDLE_MINUTES`、`CACHE_TTL`、`SESSION_SECRET`（缺省随机 32 字节 hex）、`DEBUG`；
- 人数刷新（任务 018）：`ENROLLMENT_REFRESH_CONCURRENCY`（默认 8，强制限制 1–16）、`ENROLLMENT_STALE_SECONDS`（默认 43200 = 12 小时）；
- 模拟课表：`PLAN_STORE_DIR`、`PLAN_ANALYSIS_ITERATIONS`、12 节默认作息、睡眠+洗漱/午觉阈值、压力权重、总周数、换校区用时、`PLAN_VERSION_LIMIT`；
- 基本要求默认值：必选课程、希望/规避词条、兴趣/不感兴趣方向、额外注意事项；
- AI：`AI_CONFIG_DIR`、`AI_MASTER_KEY_PATH`、`AI_PROVIDERS_FILE`、`AI_SYSTEM_PROMPT`；
- 评价库：`RATINGS_DIR`、`RATINGS_MAX_ZIP_MB`；
- 统一运行数据（任务 013 s1）：`dataDir`（`SCU_DATA_DIR` 优先；Linux/其他 `$XDG_DATA_HOME/scu-course-tool` 或 `~/.local/share/scu-course-tool`、macOS `~/Library/Application Support/scu-course-tool`、Windows `%APPDATA%\scu-course-tool`）、`COURSE_CACHE_DIR`（默认 `<dataDir>/courses`）、`APP_SETTINGS_FILE`（默认 `<dataDir>/app.json`）、`SESSIONS_DIR`（默认 `<dataDir>/sessions`）、`CREDENTIALS_FILE`（默认 `<dataDir>/credentials.json`）；计划、评价、AI 路径默认也都基于 `dataDir`。

JSON 型环境变量缺失、非法或为空时回退默认值；标量数字非法时回退默认值；`AI_MASTER_KEY_PATH` / `AI_PROVIDERS_FILE` 的默认值随 `AI_CONFIG_DIR`（缺省 `dataDir`）推导。所有既有环境变量名保留且优先。默认作息、压力权重、基本要求词条、额外注意事项与系统提示词文本与 Python 版完整保留。

## 关系

### 调用 / 引用

- `node:crypto` — 生成缺省 `SESSION_SECRET`
- `node:os` / `node:path` — 推导用户目录默认路径

### 被依赖

- `server/src/app.ts` — 读取 cookie 密钥
- `server/src/index.ts` — 读取 HOST/PORT/DEBUG
- `server/src/lib/http.ts` — 读取域名白名单、超时与重定向上限

## 关键词

### 类型

- `Settings` — 全部配置项的接口
- `PeriodTimeConfig` / `StressWeightsConfig` — 作息与压力权重结构
- `EnvRecord` — 可注入环境变量类型

### 函数

- `loadSettings(env)` — 从环境构造配置，每次返回独立默认数组/对象
- `defaultDataDir(env?, platform?)` — 按平台解析统一数据目录，env 与 platform 可注入测试
- `jsonEnv<T>(env, name, fallback)` — JSON 环境变量解析与回退
- `envInt` / `envFloat` / `envString` — 标量环境变量解析
- `clampInt(value, min, max)` — 把整数限制在区间内（人数刷新并发 1–16）

### 常量

- `DEFAULT_PERIOD_TIMES` — 四川大学 12 节作息
- `DEFAULT_STRESS_WEIGHTS` — per_period/early/late/consecutive/campus_transfer
- `DEFAULT_REQUIRED_COURSES` / `DEFAULT_PREFERRED_TAGS` / `DEFAULT_AVOID_TAGS`
- `DEFAULT_EXTRA_NOTES` — 分析偏好与候选/临时展示课表约定
- `DEFAULT_AI_SYSTEM_PROMPT` — 模拟课表操作边界提示词
- `settings` — 进程级配置单例

### 配置项

- `host` / `port` — 默认 `127.0.0.1` / `8000`
- `enrollmentRefreshConcurrency` / `enrollmentStaleSeconds` — 人数刷新并发（8，1–16）与过期阈值（12 小时）
- `dataDir` — 平台标准统一数据目录（`SCU_DATA_DIR`）
- `courseCacheDir` / `appSettingsFile` / `sessionsDir` / `credentialsFile` — 默认基于 `dataDir`
- `planStoreDir` / `ratingsDir` / `aiConfigDir` / `aiMasterKeyPath` / `aiProvidersFile` — 默认基于 `dataDir`，可被既有环境变量覆盖

## 被依赖

- `README.md`

## 任务 019

- 新增 `builtinRatingsZip`（`BUILTIN_RATINGS_ZIP`），供安装包内置评价库自动导入使用。
