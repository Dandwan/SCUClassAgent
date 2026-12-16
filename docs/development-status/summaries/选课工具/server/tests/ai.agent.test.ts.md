# 选课工具/server/tests/ai.agent.test.ts

## 功能

AI Agent 循环测试（任务 012 s9），移植 `backend/tests/test_ai_agent.py` 的全部用例，覆盖：

- 循环：普通回复事件顺序 `start/delta/done`、基本要求注入系统提示词、设置读取失败回退默认提示词、多工具调用与跨片参数累积、13 轮工具调用不设上限、历史完整保留不截断。
- ask_user：暂停不发出 done、pending 保存问题与选项、answer 恢复并发 `resumed=true`、重复回答 409、并发回答只有一个成功、`discuss=true` 关闭问题并追加讨论用户消息。
- 错误：未配置上游返回可读错误、上游不支持 tools 返回可读错误，且事件 JSON 不含假 Key。
- 计划工具：`plan_optimize` `apply=true` 版本化写回（版本 `source=ai`）、未 apply 不写计划、未登录课程检索返回登录提示。
- 评价工具：未启用返回可读错误不抛异常、教师搜索分布、教师详情最近评价倒序、课程评价不返回 `check_dist`、正文检索关键词与教师/课程过滤。
- 注册表：工具名不含 `select`/`grab` 且必需工具存在、`search_courses` 描述指向评价工具、发送 schema 无内部 handler、HTTP 错误分类安全。
- 所有依赖注入临时计划/评价库与脚本化假流；不联网、不使用真实 API Key。

## 关系

### 调用 / 引用

- `选课工具/server/src/ai/agent.ts` — 被测模块。
- `选课工具/server/src/ai/providers.ts` — 创建并启用临时上游。
- `选课工具/server/src/plans/{store,tools}.ts` — 临时计划存储与注入课程目录。
- `选课工具/server/src/models/schemas.ts` — 计划设置与课程夹具。
- `vitest`、`node:fs/promises`、`node:os`、`node:path`。

### 被依赖

- 无。

## 关键词

### 导出

- 无（测试文件）。

### 安全

- 脚本化假流不联网 / 临时目录 / 假 Key 断言不出现在事件 / 断言无真实选课工具
