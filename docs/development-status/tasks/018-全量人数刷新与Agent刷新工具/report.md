# 018 实现报告 — 全量人数刷新与 Agent 刷新工具

## 实现

- 后端：`ENROLLMENT_REFRESH_CONCURRENCY`（默认 8）与 `ENROLLMENT_STALE_SECONDS`（默认 43200）；`refreshEnrollments` 并发池刷新；缓存新增 `enrollmentsUpdatedAt`、`getEnrollmentsUpdatedAt`、`isEnrollmentStale`；`fetchAvailableCourses` 网络抓取后按新鲜度自动刷新人数；刷新接口返回 `updated/failed/updated_at`。
- 前端：「刷新人数」刷新当前 mode 全部缓存课程，每批 500，300 秒超时，显示 `刷新中 x/y` 并逐批合并/PATCH；课程卡进度条改为按选中概率显示。
- Agent：新增 `refresh_enrollments`、`sync_courses` 只读工具；`search_courses` 返回 `enrollments_updated_at`/`stale`；工具描述与系统提示要求 12 小时过期先刷新；工具名仍不含 `select`/`grab`。
- DeepSeek 误报：`classifyHttpError` 仅在明确 `not supported`/`does not support` 时判定不支持；普通 400/422 返回脱敏原因；新增工具轮次消息规范化；4xx 日志脱敏截断。

## 验证

- 服务端：47 个测试文件、696 个用例通过；`npm run typecheck` 通过。
- 前端：`npm run build` 通过，`npm run lint` 0 error（仅既有 warning）。
- 全量真实冒烟（本机登录会话，只读）：6411 门课程，6304 门查到实时人数，耗时 40.2 秒，无 429；自动推断学期 `2026-2027-2-1`；`enrollmentsUpdatedAt` 已写入。
- DeepSeek（用户 Key）：probe、24 工具流式请求、assistant(tool_calls)+tool 第二轮均 200，确认不是模型不支持。

## 遗留

- 未构建 Linux/Windows 安装包（用户要求所有问题修完后再统一构建）。
- 6400 门全量刷新约 40 秒；教务若限流可调低 `ENROLLMENT_REFRESH_CONCURRENCY`。
- 刷新接口本身不写盘，依赖调用方 PATCH 或 Agent 工具写回。

## 审查复核

- s1–s4 的 g3 越过原因均为“本 stage 不改 knowledge/，由 s5 统一收口”。s5 已更新 `knowledge/规范.md`、`模块设计.md`、`背景.md`，并在全量验证后提交；无代码缺口。
- 全量真实冒烟：6411 门课程、6304 门查到实时人数、40.2 秒、无 429；学期自动推断 `2026-2027-2-1`；新鲜度时间已写入。
- DeepSeek 误报复核：官方 `deepseek-flash` 探测、24 工具流式请求、工具结果回传第二轮均 200；新错误分类只在明确 not supported 时提示不支持。
- 遗留：未构建 Linux/Windows 安装包。
