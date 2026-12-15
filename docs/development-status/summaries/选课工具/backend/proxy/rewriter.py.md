# proxy/rewriter.py

## 功能

URL 重写器。负责将教务系统 HTML 中的 URL（action/href/src）重写为代理路径，处理内联 CSS url() 中的 URL。不改写 `<script>` 标签内的 URL。支持相对路径解析，只改写白名单域名内的 URL。

使用 Python 内置 `html.parser` 进行 HTML 解析（任务 002 从 `lxml` 改为 `html.parser`，减少外部依赖）.

## 关系

### 调用 / 引用

- `config.py` — 读取白名单域名列表

### 被导入

- `proxy/handler.py` — 门面重新导出
- `proxy/forwarder.py` — 调用 `rewrite_html()` 重写 HTML

## 关键词

### 函数

- `is_domain_allowed(url)` — 检查 URL 是否在白名单域名内
- `rewrite_url(raw_url, page_url, proxy_prefix)` — 将单个 URL 重写为代理路径
- `rewrite_html(html, base_url)` — 重写整个 HTML 文档中的所有 URL

## 被依赖

<!-- 无已知消费者 -->

