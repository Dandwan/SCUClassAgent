# proxy/forwarder.py

## 功能

请求转发器。负责将前端请求转发到教务系统：获取教务页面并重写 HTML、转发表单 POST 并跟随重定向（捕获 Cookie）、检测登录是否成功（通过 URL 域名/Cookie token/页面关键字）。

## 关系

### 调用 / 引用

- `config.py` — 读取重定向上限、代理超时
- `proxy/rewriter.py` — 调用 `rewrite_html()` 重写响应 HTML

### 被导入

- `proxy/handler.py` — 门面重新导出
- `routers/proxy.py` — 登录/提交端点调用 `fetch_and_rewrite()`、`forward_request()`、`detect_login_success()`

## 关键词

### 类

- `TooManyRedirects` — 超出最大重定向次数异常

### 函数

- `fetch_and_rewrite(client, url)` — 异步获取教务页面并返回重写后 HTML
- `forward_request(client, method, url, data, headers)` — 转发请求，跟随重定向，捕获 Cookie
- `detect_login_success(response, cookies)` — 多策略检测登录是否成功

## 被依赖

<!-- 无已知消费者 -->

