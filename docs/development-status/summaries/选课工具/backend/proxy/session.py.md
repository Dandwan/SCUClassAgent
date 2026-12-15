# proxy/session.py

## 功能

教务系统 HTTP 客户端管理器。管理教务系统的 Cookie 存储和会话关联。每个浏览器 session 对应一个服务端教务会话。Cookie 仅存内存，30 分钟闲置自动清理。使用 `asyncio.Lock` 保护字典的并发写入。

## 关系

### 调用 / 引用

- `config.py` — 读取会话过期时间、代理超时

### 被导入

- `routers/proxy.py` — 创建/管理客户端、保存 Cookie、检查登录状态
- `routers/schedule.py` — 获取客户端、检查登录状态
- `routers/courses.py` — 获取客户端、检查登录状态

## 关键词

### 类

- `JWClientManager` — 会话管理器。内部字典 `{session_id: {client, logged_in, last_access}}`

### 函数

- `client_manager` — 全局 `JWClientManager` 单例
- `get_jw_session(session_id)` — 获取或创建 httpx 客户端
- `save_cookies(session_id, response)` — 从响应中保存 Cookie
- `is_logged_in(session_id)` — 判断会话是否已登录
- `set_logged_in(session_id, logged_in)` — 设置登录状态
- `get_client(session_id)` — 获取现有客户端（不创建新会话）

## 被依赖

<!-- 无已知消费者 -->

