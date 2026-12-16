# 选课工具/server/tests/proxy.session.test.ts

## 功能

会话管理测试（任务 012 s2），数据目录全部为系统临时目录：

- cookie 文件名 `sha256(session_id)[:32].json`；
- 加载 session 专属 JSON、`saveCookies` 原子写 0600/0700、跨 manager JSON 往返；
- 损坏 JSON 删除并回退空会话；旧 `.pkl` 被忽略且不删除；
- 启动时最新 JSON 远程校验 200/非 200 与共享 cookie 回退；
- 闲置超时清理与 `destroy` 删除文件、`getOrCreate` 顺带清理。

## 关系

### 调用 / 引用

- `vitest`、`node:fs/promises`、`node:os` — 测试与临时目录。
- `选课工具/server/src/config.ts` — 默认配置。
- `选课工具/server/src/proxy/session.ts` — 被测模块。
- `选课工具/server/tests/proxy.helpers.ts` — mock 请求函数。

## 关键词

- 注入 `requestFn` 与 `now`，不访问真实教务。

## 被依赖

<!-- 无已知消费者 -->

