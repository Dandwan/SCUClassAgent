# proxy/handler.py

## 功能

向后兼容门面模块。从 `rewriter` 和 `forwarder` 子模块重新导出所有公共函数。

## 关系

### 调用 / 引用

- `proxy/rewriter.py` — 重新导出 `is_domain_allowed`、`rewrite_url`、`rewrite_html`
- `proxy/forwarder.py` — 重新导出 `TooManyRedirects`、`fetch_and_rewrite`、`forward_request`、`detect_login_success`

### 被导入

暂未被任何文件直接导入（路由已直接引用子模块）；保留供向后兼容。

## 被依赖

<!-- 无已知消费者 -->

