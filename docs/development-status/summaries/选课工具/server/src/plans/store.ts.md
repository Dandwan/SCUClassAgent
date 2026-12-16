# 选课工具/server/src/plans/store.ts

## 功能

模拟课表持久化（任务 012 s4，任务 011 s1 扩展三类课表与恒定课表）：

- 路径：`<PLAN_STORE_DIR>/<sha256(client_id)[:32]>.json`；文件结构 `{settings, plans, history}`，字段名与旧版逐字段一致。
- 原子写（临时文件 + rename、0600、目录 0700），按 client 的 `KeyedMutex` 串行化；损坏 JSON 隔离为 `.corrupt-<ts>` 后回退空状态。新增写操作全部经同一把每 client 锁与 `writeJsonFileAtomic`。
- `PlanStore` 提供计划 CRUD、重命名、删除、深拷贝复制、加课/批量加课/删课/批量删课/替换/patch、设置读写、版本快照与 `PLAN_VERSION_LIMIT`（默认 50）、版本列表/详情/回滚。
- 读旧 JSON 时由 zod 补齐新增字段默认值：`Plan.kind` 缺省 `candidate`、`PlanItem.constant` 缺省 `false`；旧 `PlanSettings` 缺字段从默认设置补齐，空 `periods` 回退 12 节默认作息；不删除既有字段或历史。
- 三类课表：`listPlans` 默认排除 `kind=constant`，临时方案置顶、候选其次；`KIND_PRIORITY` 固定排序权重。
- 恒定课表单例：`getConstantPlan` / `getConstantSummary` 读取；`createConstantPlan` 固定名称「恒定课表」，已有非空恒定课表时幂等返回，已有空表则填充而不新建；空课程不创建空表。
- `createPlan` 不再依据 `prefab` / `from_schedule` 过滤，新方案默认复制当时恒定课表课程并标记 `constant=true`；显式传入课程按键去重，恒定课程优先；`kind` 仅接受临时/候选。
- 恒定标记语义：向恒定课表加课/替换一律 `constant=true`；向非恒定方案加课/替换/patch 时，若 `(course_code, seq_code)` 存在于恒定课表则标记恒定；`duplicatePlan` 复制临时仍为临时、复制恒定为候选，课程深拷贝保留恒定标记。
- `cleanupTemporaryPlans`：单次原子写删除所有 `kind=temporary` 方案及其版本历史，只删该类型。
- `removeConstantCourses`：只减不增，仅移除给定键的课程，不新增、不动其它方案；无匹配时不写文件、不产生版本。
- `setPlanKind`：仅允许临时⇄候选；恒定课表拒绝修改类型。
- `ensureDefaultPlan` 保留签名但不再写任何数据（返回 `[false, null]`），旧「当前课表」预置逻辑停用，由恒定课表引导替代。
- 版本历史宽松解析：任一计划历史损坏只丢弃该计划历史，不影响计划主体；版本按计划 ID 过滤并裁剪到上限；每次变更在写盘前记录快照，回滚本身再生成新版本。
- `defaultPlanSettings`/`normalizePlanSettings` 导出，供分析与序列测试复用；`MAX_VERSIONS`、`CONSTANT_PLAN_NAME` 与 `getStore()` 单例导出。

## 关系

### 调用 / 引用

- `node:crypto`、`node:fs/promises`、`node:path` — 随机 ID 与文件操作。
- `选课工具/server/src/config.ts` — `planStoreDir`、`planVersionLimit` 与默认设置。
- `选课工具/server/src/lib/hash.ts` — `sha256Hex`。
- `选课工具/server/src/lib/json.ts` — `writeJsonFileAtomic`、`isNodeError`。
- `选课工具/server/src/lib/lock.ts` — `KeyedMutex`。
- `选课工具/server/src/models/schemas.ts` — Plan/PlanItem/PlanSettings/PlanKind/版本模型与 zod 校验。

### 被依赖

- `选课工具/server/src/plans/constant.ts` — 恒定课表读取、建立与只减不增移除。
- 计划工具层与路由（s2）。
- `选课工具/server/tests/plans.store.test.ts`、`plans.versions.test.ts`、`plans.constant.test.ts` — CRUD、旧 JSON、原子写、恒定与版本用例。

## 关键词

### 导出

- `PlanStore`、`getStore`
- `PlanNotFoundError`、`DuplicateItemError`、`ItemNotFoundError`、`VersionNotFoundError`
- `defaultPlanSettings`、`normalizePlanSettings`、`MAX_VERSIONS`、`CONSTANT_PLAN_NAME`
- `ConstantRemovalResult`、`PlanState`、`PlanStoreOptions`、`EnsureDefaultPlanDeps`、`PlanSource`

### 数据 / 安全

- 客户端哈希文件名 / 0600/0700 / 原子写 / 按 client 锁 / 旧 JSON 兼容 / 损坏隔离 / 版本上限 / 依赖注入 / 恒定单例 / 只减不增 / 临时清理原子性

## 被依赖

<!-- 无已知消费者 -->

