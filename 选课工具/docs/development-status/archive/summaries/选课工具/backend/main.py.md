# main.py

## 功能

FastAPI 应用入口。创建 FastAPI 实例，注册 CORS 中间件（开发/生产），挂载 session 中间件，注册所有子路由（proxy/schedule/courses），提供 `/api/health` 健康检查端点。

## 关系

### 调用 / 引用

- `config.py` — 读取 CORS origins、session secret
- `routers/proxy.py` — 挂载代理路由
- `routers/schedule.py` — 挂载课表路由
- `routers/courses.py` — 挂载课程路由

### 被导入

- 无（入口文件）

## 关键词

### 函数

- `health()` — 返回 `{"status": "ok"}`
