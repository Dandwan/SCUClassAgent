# 选课工具/server/tests/plans.store.test.ts

## 功能

`plans/store.ts` 的 Vitest 用例（任务 012 s4），移植原 Python `test_plan_store.py` 全部用例并新增旧格式与字段对齐断言：

- 计划 CRUD、重命名、复制深拷贝、删除；加课/删课/patch 与错误类型。
- 文件名 32 位哈希、无残留临时文件、state/plan/item 字段数量与旧版一致。
- 损坏文件隔离为 `.corrupt-*` 且可恢复；双客户端隔离；并发创建不丢数据。
- 默认设置 12 节四川大学作息与基本要求；旧设置 JSON 默认补齐；显式空字段保留；设置往返。
- 新增旧格式完整状态 JSON 读取：旧字段值保持、缺失字段补默认。
- `ensureDefaultPlan` 幂等、保留全部课程并标记必修为预制、空课表/未登录不创建；课表获取与转换依赖注入。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/store.ts` — 被测算子。
- `选课工具/server/src/plans/weeks.ts` — 测试用课表转换解析周次。

## 关键词

### 用例分组

- CRUD / 存储与原子写 / 设置兼容 / 旧 JSON / 默认计划预置
