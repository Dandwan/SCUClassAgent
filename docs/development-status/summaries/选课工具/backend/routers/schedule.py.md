# routers/schedule.py

## 功能

课表 API 路由。提供 `GET /api/schedule` 端点，返回当前用户的课表数据。若未登录（无教务会话）返回 401。

## 关系

### 调用 / 引用

- `proxy/session.py` — 检查登录状态、获取客户端
- `scraper/schedule.py` — 调用 `fetch_user_schedule()`

## 关键词

### 函数

- `get_schedule(request)` — GET /api/schedule 端点

## 被依赖

<!-- 无已知消费者 -->

