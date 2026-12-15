# config.py

## 功能

配置管理模块。使用 `dataclass` 从环境变量读取所有配置项，提供合理默认值。包含教务系统基地址、学期 planCode、监听地址、CORS 域名白名单、代理超时、抓取间隔、会话过期时间、缓存 TTL 和会话密钥。

任务 005 追加模拟课表配置：计划持久化目录（默认 `~/.cache/scu-course-tool/plans`）、蒙特卡洛分析迭代次数、12 节默认作息、睡眠+洗漱时长、午觉充足阈值、压力公式默认权重、无法推导时的总周数。复杂结构（作息/权重）支持 JSON 格式环境变量覆盖；其余支持标量环境变量覆盖。

## 关系

### 被导入

- `main.py` — 读取 CORS origins、session secret
- `proxy/session.py` — 读取会话过期时间、代理超时
- `proxy/rewriter.py` — 读取白名单域名
- `proxy/forwarder.py` — 读取重定向上限、代理超时
- `scraper/courses.py` — 读取抓取间隔、缓存 TTL、planCode
- `scraper/schedule.py` — 读取缓存 TTL、planCode
- `plans/weeks.py` — 读取 `default_total_weeks`
- `plans/store.py` — 读取计划存储目录、默认作息/阈值/权重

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
