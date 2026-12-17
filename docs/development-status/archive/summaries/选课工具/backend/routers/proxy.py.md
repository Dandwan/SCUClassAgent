# backend/routers/proxy.py

## 功能

代理路由。提供教务系统反向代理登录流程及筛选选项的共六个端点：

- `GET /api/proxy/login-html` — 获取教务登录页 HTML，以 JSON 包裹返回（用于前端内联渲染）
- `GET /api/proxy/login` — 返回重写后的登录页面 HTML（兜底端点）
- `POST /api/proxy/submit` — 提交登录表单并捕获 Cookie（统一返回 JSON，自动 MD5 哈希密码）
- `GET /api/proxy/content` — 通用代理资源，含 SSRF 域名白名单校验
- `GET /api/proxy/status` — 登录状态查询
- `GET /api/proxy/filter-options` — 返回筛选选项（院系/课程类别/二级类别/校区），从教务选课页面 <select> 元素动态解析，30 分钟全局缓存。解析失败时回退硬编码列表兜底。所有编号均实时获取，不硬编码。

## 关系

### 调用 / 引用

- `config.py` — 读取 JW_BASE_URL
- `proxy/forwarder.py` — 调用 fetch_and_rewrite、forward_request、TooManyRedirects、detect_login_success
- `proxy/rewriter.py` — 调用 is_domain_allowed（SSRF 防护）
- `proxy/session.py` — 调用 client_manager、save_cookies、is_logged_in、set_logged_in
- `bs4.BeautifulSoup` — 解析教务选课页面 HTML 提取 <select> 选项

### 被导入

- `routers/courses.py` — 调用 `_get_filter_options()` 提供筛选选项

## 关键词

### 常量 / 变量

- `_filter_options_cache` — 筛选选项全局缓存（timestamp + data，TTL 30 分钟）
- `_FILTER_CACHE_TTL` — 筛选选项缓存 TTL（1800 秒）

### 函数

- `_md5(text)` — 计算字符串 MD5 哈希
- `_hash_jw_password(raw_password)` — 按教务前端 JS 公式对密码进行 MD5 加盐哈希
- `proxy_login_html(request)` — GET /api/proxy/login-html（任务 002 新增）
- `proxy_login(request)` — GET /api/proxy/login
- `proxy_submit(request, data)` — POST /api/proxy/submit（任务 002 改为统一 JSON 响应）
- `proxy_content(url, request)` — GET /api/proxy/content
- `proxy_status(request)` — GET /api/proxy/status
- `proxy_filter_options(request)` — GET /api/proxy/filter-options（新增端点）
- `_get_filter_options(request)` — 从教务 freeCourse/index 页面解析 <select>，提取院系/类别/校区选项，全局缓存 30 分钟。返回格式 `{departments, categories, categories2, campuses}`，每项为 `[{code, name}]`
- `_hardcoded_filter_options()` — 硬编码兜底筛选选项（仅在页面解析失败且无缓存时使用）
