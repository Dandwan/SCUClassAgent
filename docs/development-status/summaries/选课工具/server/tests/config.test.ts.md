# 选课工具/server/tests/config.test.ts

## 功能

`config.ts` 的 Vitest 用例：默认监听 `127.0.0.1:8000`、既有默认常量、平台标准 `dataDir` 及其派生的 plans/sessions/courses/credentials/AI/ratings/app 路径、每次调用返回独立默认数组；标量/JSON 环境变量覆盖（含 `SCU_DATA_DIR`、`SESSIONS_DIR`、`CREDENTIALS_FILE`）；非法 JSON 与非法数字回退默认值；`AI_CONFIG_DIR` 推导主密钥与上游文件路径、显式覆盖优先；任务 018 新增 `ENROLLMENT_REFRESH_CONCURRENCY`（默认 8，`99→16`、`0→1`、非法→8）与 `ENROLLMENT_STALE_SECONDS`（默认 43200）的默认/覆盖/钳制断言。测试通过 `loadSettings(env)` 注入环境，不修改 `process.env`。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — loadSettings 与默认常量

## 关键词

### 用例分组

- 默认值 / 平台标准数据目录与子路径 / 默认数组独立 / 人数刷新并发与过期阈值
- 标量环境变量（含统一目录相关）/ JSON 环境变量 / 非法回退 / AI 路径推导 / 并发钳制 1–16

## 被依赖

<!-- 无已知消费者 -->

