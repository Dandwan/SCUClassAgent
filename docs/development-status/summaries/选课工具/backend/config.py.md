# config.py

## 功能

配置管理模块。使用 `dataclass` 从环境变量读取所有配置项，提供合理默认值。包含教务系统基地址、学期 planCode、监听地址、CORS 域名白名单、代理超时、抓取间隔、会话过期时间、缓存 TTL 和会话密钥。

任务 005 追加模拟课表配置：计划持久化目录（默认 `~/.cache/scu-course-tool/plans`）、蒙特卡洛分析迭代次数、12 节默认作息、睡眠+洗漱时长、午觉充足阈值、压力公式默认权重、无法推导时的总周数。复杂结构（作息/权重）支持 JSON 格式环境变量覆盖；其余支持标量环境变量覆盖。

任务 006 s3 追加 AI 配置：AI 配置目录（默认 `~/.config/scu-course-tool/`）、本机主密钥路径（`ai_master.key`）、上游存储文件（`ai_providers.json`）、计划版本上限（默认 50）与默认系统提示词；全部支持环境变量覆盖。`ai_master_key_path` / `ai_providers_file` 的默认值随 `AI_CONFIG_DIR` 推导。任务 009 移除 Agent 最大工具轮次与对话历史上限配置，二者不再人为限制。

## 关系

### 被导入

- `main.py` — 读取 CORS origins、session secret
- `proxy/session.py` — 读取会话过期时间、代理超时
- `proxy/rewriter.py` — 读取白名单域名
- `proxy/forwarder.py` — 读取重定向上限、代理超时
- `scraper/courses.py` — 读取抓取间隔、缓存 TTL、planCode
- `scraper/schedule.py` — 读取缓存 TTL、planCode
- `plans/weeks.py` — 读取 `default_total_weeks`
- `plans/store.py` — 读取计划存储目录、默认作息/阈值/权重、`plan_version_limit`
- `ai/crypto.py` — 读取 `ai_master_key_path`
- `ai/providers.py` — 读取 `ai_providers_file`
- `ai/agent.py` — 读取 `ai_system_prompt`（任务 009 起不再读取轮次/历史上限）
- `ratings/store.py` — 读取 `RATINGS_DIR`、`RATINGS_MAX_ZIP_MB`

## 关键词

### 类

- `Settings` — 配置数据类，包含所有配置项

### 函数

- `Settings.__init__` — 使用 `os.getenv` 读取环境变量并提供默认值
- `_json_env(name, default)` — 读取 JSON 环境变量，缺失或非法时回退默认值

### 配置项

- `plan_store_dir` — 计划 JSON 落盘目录（环境变量 `PLAN_STORE_DIR`）
- `plan_analysis_iterations` — 蒙特卡洛迭代次数（`PLAN_ANALYSIS_ITERATIONS`，默认 1000）
- `default_period_times` — 12 节默认起止钟点（`DEFAULT_PERIOD_TIMES` JSON）
- `default_sleep_wash_minutes` — 睡眠+洗漱分钟数（默认 540）
- `default_nap_sufficient_minutes` — 午觉充足阈值（默认 60）
- `default_stress_weights` — 压力公式默认权重（`DEFAULT_STRESS_WEIGHTS` JSON）
- `default_total_weeks` — 无周次数据时的总周数（默认 16）
- `ai_config_dir` — AI 配置目录（`AI_CONFIG_DIR`，默认 `~/.config/scu-course-tool`）
- `ai_master_key_path` — 本机主密钥路径（`AI_MASTER_KEY_PATH`）
- `ai_providers_file` — 多上游 JSON 路径（`AI_PROVIDERS_FILE`）
- `plan_version_limit` — 每计划版本上限（`PLAN_VERSION_LIMIT`，默认 50）
- `ai_system_prompt` — 默认系统提示词（`AI_SYSTEM_PROMPT`）
- `_ai_config_dir()` — 读取 AI 配置目录环境变量
- `RATINGS_DIR` — 评价数据根目录（`RATINGS_DIR`，默认 `~/.config/scu-course-tool/ratings`）
- `RATINGS_MAX_ZIP_MB` — 评价 zip 导入大小上限 MB（`RATINGS_MAX_ZIP_MB`，默认 50）

## 任务 010 s7（教师评价数据）

- 新增 `RATINGS_DIR`（评价数据根目录，默认 `~/.config/scu-course-tool/ratings`）与
  `RATINGS_MAX_ZIP_MB`（导入 zip 大小上限，默认 50 MB），均可用同名环境变量覆盖。
- 启用状态文件由 `ratings/store.py` 放在 `RATINGS_DIR` 同级的 `ratings.json`。

## 任务 007 s1（基本要求与默认作息）

- 默认 12 节作息改为四川大学作息表：1 节 08:15-09:00、2 节 09:10-09:55、3 节 10:15-11:00、4 节 11:10-11:55、5 节 13:50-14:35、6 节 14:45-15:30、7 节 15:40-16:25、8 节 16:45-17:30、9 节 17:40-18:25、10 节 19:20-20:05、11 节 20:15-21:00、12 节 21:10-21:55；仍可用 `DEFAULT_PERIOD_TIMES` 覆盖。
- 新增配置项：`default_campus_transfer_minutes`（默认 30）、`default_required_courses`（默认英语、体育）、`default_preferred_tags`（有趣/轻松/给分高/水课/有价值/老师讲课好/选中概率高/本校区/接受跨校区）、`default_avoid_tags`（给分低/考勤频繁/作业多/早八/晚课）、`default_interest_directions` / `default_disinterest_directions`（默认空）、`default_extra_notes`（含「分析所有尽可能符合条件的课程。同一门课程要分析不同的老师。」与候选课表/临时展示课表使用约定）。列表项支持 JSON 环境变量覆盖。

## 被依赖

<!-- 无已知消费者 -->

