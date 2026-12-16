# 选课工具/server/src/routers/grab.ts

## 功能

抢课任务管理与路由（任务 012 s8），对齐原 Python `routers/grab.py`：

- `POST /courses/grab/start`：校验登录与课程非空后创建任务并启动后台轮询；响应 `{task_id,status,total}`，创建态为 `waiting`。
- `GET /courses/grab/status`：按 `task_id` 返回任务详情；不存在 404「抢课任务不存在」。
- `POST /courses/grab/stop`：停止任务（幂等），已结束任务也可再次停止；不存在 404。
- `POST /courses/grab/captcha`：仅 `captcha` 状态可提交验证码并唤醒等待；不存在 404、状态不符 400。
- `GET /courses/grab/list`：当前会话任务列表，最新创建在前。
- `POST /courses/grab/add`：按 `(course_code, seq_code)` 追加去重；`completed/stopped` 且有新增时以 `start_time="now"` 重启。
- 未登录统一 401「未登录」；响应统一 `{success,data,error}`。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — 教务基地址。
- `选课工具/server/src/routers/courses.ts` — `doSingleSelect`/`fetchFajhh` 与结果类型。
- `选课工具/server/src/models/schemas.ts` — 抢课请求/状态模型。
- `选课工具/server/src/proxy/session.ts` — 默认会话管理器（`isLoggedIn`/`getOrCreate`）。
- `选课工具/server/src/routers/proxy.ts` — `sessionIdFromRequest`。
- `node:crypto` — 任务 ID；`zod` — 请求体/查询校验。

### 被导入

- `选课工具/server/tests/routers.grab.test.ts` — 任务管理与路由用例。

## 关键词

### 导出

- `GrabTaskManager` — 任务创建、启动、停止、列表、追加、验证码提交。
- `GrabTask` — 单任务状态与验证码等待状态机。
- `grabManager` — 全局单例。
- `grabRoutes` — FastifyPluginAsync，接收 `{ manager?, taskManager? }`，`onClose` 停止全部任务。
- `cancellableDelay` — 可被 `AbortSignal` 取消的定时等待。
- 类型 `GrabSessionManager` / `SingleSelectFn` / `FetchFajhhFn` / `GrabLogger` / `GrabTaskManagerOptions` / `GrabRoutesOptions`。

## 被依赖

<!-- 无已知消费者 -->

