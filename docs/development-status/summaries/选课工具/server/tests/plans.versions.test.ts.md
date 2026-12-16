# 选课工具/server/tests/plans.versions.test.ts

## 功能

`plans/store.ts` 版本历史的 Vitest 用例（任务 012 s4），移植原 Python `test_plan_versions.py` 的存储层用例：

- 每次变更生成版本、AI 来源标记、批量/替换单快照、替换保持位置。
- 版本上限裁剪到 `PLAN_VERSION_LIMIT`（50），验证最早保留版本。
- 回滚生成新版本、AI 回滚来源、计划或版本不存在错误。
- 损坏历史不影响计划主体、历史非对象忽略、10 个并发加课被串行化且版本唯一。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/store.ts` — 被测算子。

## 关键词

### 用例分组

- 版本记录 / 上限 / 回滚 / 韧性 / 并发

### 说明

- 原文件中的 `TestVersionApi`（FastAPI TestClient 端点用例）留待 s6 计划路由阶段移植，本阶段不实现路由。

## 被依赖

<!-- 无已知消费者 -->

