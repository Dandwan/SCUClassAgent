# frontend/src/hooks/useOneClickSelect.ts

## 功能

一键选课前端编排（任务 007 s5）。只负责用户二次确认后的真实提交流程，不注册为 AI 工具，也不自动启动。

- `runPreflight(planId)`：调用只读端点 `GET /api/plans/{id}/select-preflight`，保存 `candidates`/`skipped`/`failed` 与错误状态。
- `start(candidates)`：按传入的候选顺序逐门调用既有 `batchSelectCourses([{course_code, seq_code}])`，每门单独请求以避开 15 秒超时，门与门之间随机等待 3 至 8 秒；运行中由 ref 阻止重复启动。
- 取消 `cancel()`：标记停止并唤醒验证码/随机等待，不再提交下一门；已完成的提交结果保留，结束后统一失效课表、计划、分析与版本 query。
- 验证码：某门返回 `need_captcha` 时拉取 `fetchSelectCaptcha()` 并暂停队列，暴露 `captcha` 状态；`submitCaptcha(code)` 只重试该门，仍需要验证码则重新拉图并提示，`cancelCaptcha()` 停止后续提交。
- 异常处理：请求抛错（含网络异常）时把当前门记为失败、停止后续提交并设置 `networkError`；每门成功/失败都进入 `results` 清单。
- `reset()`：清空预检与结果，运行中不打断队列。

## 关系

### 调用 / 引用

- `api/client.ts` — `fetchPlanSelectPreflight`、`batchSelectCourses`、`fetchSelectCaptcha`、`SelectPreflightItem`、`SelectPreflightResult`
- `@tanstack/react-query` — `useQueryClient` 失效课表/计划/分析/版本 query
- `react` — `useState`、`useRef`、`useCallback`、`useEffect`

### 被导入

- `pages/PlansPage.tsx` — 一键选课按钮、确认框、进度、验证码弹窗与结果清单

## 关键词

### 类型

- `OneClickSelectResult` — 单门提交结果（`success`/`failed`、消息）
- `OneClickCaptchaState` — 当前验证码课程与图片

### 函数

- `useOneClickSelect()` — 返回预检/运行/结果/验证码状态与 `runPreflight`、`start`、`cancel`、`submitCaptcha`、`cancelCaptcha`、`reset`
- `randomInterval()` — 3 至 8 秒随机间隔
- `toResult()` — 统一单门结果结构

### 常量

- `MIN_INTERVAL_MS` / `MAX_INTERVAL_MS` — 随机等待下限与上限

## 被依赖

<!-- 无已知消费者 -->

