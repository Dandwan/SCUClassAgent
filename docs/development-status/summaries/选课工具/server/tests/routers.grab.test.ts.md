# 选课工具/server/tests/routers.grab.test.ts

## 功能

抢课任务管理与路由测试（任务 012 s8），使用注入的 mock 会话管理器、mock 教务客户端与 mock 选课函数，不访问真实教务：

- 任务管理器：失败课程按 `1/max_frequency` 最小间隔重试、开始时间未到等待、fajhh 失败每 5 秒重试、成功完成、`startLoop` 幂等。
- 取消与清理：停止任务/`stopAll` 中止等待并唤醒验证码，断言完成后无悬挂定时器（fake timers + `vi.getTimerCount()`）。
- 验证码：进入 `captcha` 状态与图片、提交输入码后重试成功、停止唤醒、错误状态/不存在任务的错误返回。
- 任务增删：追加按 `(course_code, seq_code)` 去重，结束任务有新增时重启，全部重复不重启。
- 路由：六个端点未登录统一 401；开始空课程 400；开始/状态/列表/停止（幂等）/验证码/追加的正常与 404 分支。

## 关系

### 调用 / 引用

- `选课工具/server/src/app.ts` — `createBaseApp` 与签名 cookie。
- `选课工具/server/src/routers/grab.ts` — 被测模块。
- `vitest` fake timers — 轮询间隔与悬挂定时器断言。
- `选课工具/server/src/models/schemas.ts` — `SingleSelectResult`。
- `选课工具/server/src/scraper/courses.ts` — `ScraperClient` 类型。

### 被导入

- 无（测试文件）。

## 关键词

### 覆盖

- `GrabTaskManager` / `GrabTask` / `cancellableDelay` / `grabRoutes`。
- fake timers、可取消等待、验证码状态机、任务增删与 401/400/404 分支。

## 被依赖

<!-- 无已知消费者 -->

