# 选课工具/server/tests/config.test.ts

## 功能

`config.ts` 的 Vitest 用例：默认监听 `127.0.0.1:8000`、既有默认常量与用户目录路径、每次调用返回独立默认数组；标量/JSON 环境变量覆盖；非法 JSON 与非法数字回退默认值；`AI_CONFIG_DIR` 推导主密钥与上游文件路径、显式覆盖优先。测试通过 `loadSettings(env)` 注入环境，不修改 `process.env`。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — loadSettings 与默认常量

## 关键词

### 用例分组

- 默认值 / 默认数据目录 / 默认数组独立
- 标量环境变量 / JSON 环境变量 / 非法回退 / AI 路径推导

## 被依赖

<!-- 无已知消费者 -->

