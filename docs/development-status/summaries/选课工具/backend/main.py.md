# main.py

## 功能

FastAPI 应用入口。创建 FastAPI 实例，注册 CORS 中间件（开发/生产），挂载 session 中间件，注册所有子路由（proxy/schedule/courses/plans/grab/debug_select），提供 `/api/health` 健康检查端点与非 `/api/` 的透明代理 catch-all。生命周期内启动会话清理后台任务并做启动 Cookie 预验证。

任务 005 在此挂载 `plans.router`（`prefix="/api"`），暴露模拟课表相关端点。

任务 006 s3 在此挂载 `ai.router`（`prefix="/api"`），暴露 AI 上游设置端点（`/api/ai/providers*`）。

任务 010 s7 在此挂载 `ratings.router`（`prefix="/api"`），暴露评价数据管理端点（`/api/ratings/*`）。

## 关系

### 调用 / 引用

- `config.py` — 读取 CORS origins、session secret
- `routers/proxy.py` — 挂载代理路由
- `routers/schedule.py` — 挂载课表路由
- `routers/courses.py` — 挂载课程路由
- `routers/plans.py` — 挂载模拟课表路由
- `routers/ai.py` — 挂载 AI 上游设置路由
- `routers/grab.py` / `routers/debug_select.py` — 挂载抢课与调试路由
- `proxy/session.py` — 启动时 Cookie 预验证、后台会话清理

### 被导入

- 无（入口文件）

## 关键词

### 函数

- `health()` — 返回 `{"status": "ok"}`
- `lifespan(app)` — 启动清理任务与 Cookie 预验证
- `_cleanup_loop()` — 定期清理过期会话
- `_jw_proxy(path, request, method)` — 透明代理到教务系统并重写 HTML
- `jw_transparent_proxy(path, request)` — 非 API 路径的 catch-all

## 被依赖

<!-- 无已知消费者 -->

