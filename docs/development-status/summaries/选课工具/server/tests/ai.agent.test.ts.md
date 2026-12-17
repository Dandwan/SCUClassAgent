# 选课工具/server/tests/ai.agent.test.ts

## 功能

AI Agent 循环测试（任务 012 s9，任务 011 s2 增加恒定只读边界），覆盖：

- 循环：普通回复事件顺序 `start/delta/done`、基本要求注入系统提示词、设置读取失败回退默认提示词、多工具调用与跨片参数累积、13 轮工具调用不设上限、历史完整保留不截断。
- ask_user：暂停不发出 done、pending 保存问题与选项、answer 恢复并发 `resumed=true`、重复回答 409、并发回答只有一个成功、`discuss=true` 关闭问题并追加讨论用户消息。
- 错误：未配置上游返回可读错误、上游不支持 tools 返回可读错误，且事件 JSON 不含假 Key。
- 计划工具：`plan_optimize` `apply=true` 版本化写回（版本 `source=ai`）、未 apply 不写计划、未登录课程检索返回登录提示；任务 013 `search_courses` 接受 `slots` 且按课程位置完全落格过滤。
- 恒定只读：逐一断言 `plan_rename`/`plan_delete`/`plan_duplicate`/`plan_add_items`/`plan_remove_items`/`plan_replace_item`/`plan_patch_item`/`plan_optimize`/`plan_restore_version`/`plan_set_kind` 在恒定课表或恒定课程上返回含「恒定」的错误；AI 可新建临时方案、临时⇄候选切换、清理临时方案；拒绝把类型改为 `constant`。
- 评价工具：未启用返回可读错误不抛异常、教师搜索分布、教师详情最近评价倒序、课程评价不返回 `check_dist`、正文检索过滤。
- 注册表：工具名不含 `select`/`grab` 且必需工具（含 `plan_set_kind`、`plan_cleanup_temporary`）存在、发送 schema 无内部 handler、HTTP 错误分类安全。
- 所有依赖注入临时计划/评价库与脚本化假流；不联网、不使用真实 API Key。

## 关系

### 调用 / 引用

- `选课工具/server/src/ai/agent.ts` — 被测模块。
- `选课工具/server/src/ai/providers.ts` — 创建并启用临时上游。
- `选课工具/server/src/plans/{store,tools}.ts` — 临时计划存储与注入课程目录。
- `选课工具/server/src/models/schemas.ts` — 计划设置、计划项与课程夹具。
- `vitest`、`node:fs/promises`、`node:os`、`node:path`。

### 被依赖

- 无。

## 关键词

### 导出

- 无（测试文件）。

### 安全

- 脚本化假流不联网 / 临时目录 / 假 Key 断言不出现在事件 / 断言无真实选课工具 / AI 恒定写路径全部拒绝

## 被依赖

<!-- 无已知消费者 -->

