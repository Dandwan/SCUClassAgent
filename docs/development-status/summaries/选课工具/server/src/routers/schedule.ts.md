# 选课工具/server/src/routers/schedule.ts

## 功能

课表 API 路由（任务 012 s5），对齐原 Python `routers/schedule.py`：

- `GET /schedule`：校验登录会话，调用 `fetchUserSchedule` 返回 `{success:true,data:[ScheduleCourse]}`。
- 未登录返回 401「未登录」；上游失败返回 502「课表数据获取失败，教务系统暂时无法访问」。
- 支持注入会话管理器与教务基地址（测试用）。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — 教务基地址。
- `选课工具/server/src/scraper/schedule.ts` — 课表抓取。
- `选课工具/server/src/proxy/session.ts` — 默认会话管理器。
- `选课工具/server/src/routers/proxy.ts` — `sessionIdFromRequest`。

### 被导入

- `选课工具/server/tests/routers.courses.test.ts` — 课表成功/401/502 用例。

## 关键词

### 导出

- `scheduleRoutes` — FastifyPluginAsync，接收 `{ manager?, baseUrl? }`
- 类型 `ScheduleSessionManager` / `ScheduleRoutesOptions`

## 被依赖

<!-- 无已知消费者 -->

