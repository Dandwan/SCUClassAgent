# 选课工具/server/src/plans/store.ts

## 功能

模拟课表持久化（任务 012 s4），移植原 Python `plans/store.py`：

- 路径：`<PLAN_STORE_DIR>/<sha256(client_id)[:32]>.json`；文件结构 `{settings, plans, history}`，字段名与旧版逐字段一致。
- 原子写（临时文件 + rename、0600、目录 0700），按 client 的 `KeyedMutex` 串行化；损坏 JSON 隔离为 `.corrupt-<ts>` 后回退空状态。
- `PlanStore` 提供计划 CRUD、重命名、删除、深拷贝复制、加课/批量加课/删课/批量删课/替换/patch、设置读写、版本快照与 `PLAN_VERSION_LIMIT`（默认 50）、版本列表/详情/回滚。
- 读旧 JSON 时由 zod 补齐新增字段默认值：旧 `PlanSettings` 缺字段从默认设置补齐、空 `periods` 回退 12 节默认作息；计划/课程项字段保留，未知字段按 Pydantic 语义忽略。
- 版本历史宽松解析：任一计划历史损坏只丢弃该计划历史，不影响计划主体；版本按计划 ID 过滤并裁剪到上限；每次变更在写盘前记录快照，回滚本身再生成新版本。
- `ensure_default_plan` 保持旧幂等语义（仅无计划、已登录、课表非空时创建「当前课表」，从真实课表创建保留全部课程并记录版本）；课表获取 `fetchSchedule` 与 `ScheduleCourse→PlanItem` 转换 `scheduleCourseToItem` 由调用方注入，s6 接入 scraper/courseResolver。
- `defaultPlanSettings`/`normalizePlanSettings` 导出，供分析与序列测试复用；`MAX_VERSIONS` 与 `getStore()` 单例导出。

## 关系

### 调用 / 引用

- `node:crypto`、`node:fs/promises`、`node:path` — 随机 ID 与文件操作。
- `选课工具/server/src/config.ts` — `planStoreDir`、`planVersionLimit` 与默认设置。
- `选课工具/server/src/lib/hash.ts` — `sha256Hex`。
- `选课工具/server/src/lib/json.ts` — `writeJsonFileAtomic`、`isNodeError`。
- `选课工具/server/src/lib/lock.ts` — `KeyedMutex`。
- `选课工具/server/src/models/schemas.ts` — Plan/PlanItem/PlanSettings/版本模型与 zod 校验。

### 被依赖

- 计划工具层与路由（s6）。
- `选课工具/server/tests/plans.store.test.ts`、`plans.versions.test.ts` — CRUD、旧 JSON、原子写、版本与并发用例。

## 关键词

### 导出

- `PlanStore`、`getStore`
- `PlanNotFoundError`、`DuplicateItemError`、`ItemNotFoundError`、`VersionNotFoundError`
- `defaultPlanSettings`、`normalizePlanSettings`、`MAX_VERSIONS`
- `PlanState`、`PlanStoreOptions`、`EnsureDefaultPlanDeps`、`PlanSource`

### 数据 / 安全

- 客户端哈希文件名 / 0600/0700 / 原子写 / 按 client 锁 / 旧 JSON 兼容 / 损坏隔离 / 版本上限 / 依赖注入
