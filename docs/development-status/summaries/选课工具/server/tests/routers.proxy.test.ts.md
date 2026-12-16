# 选课工具/server/tests/routers.proxy.test.ts

## 功能

代理路由与密码哈希测试（任务 012 s2）：

- `md5WithVersion` 的 v6 盐值与 `hashJwPassword` 已知向量；
- `status` 首次创建签名会话；`login-html` 重写/上游 502；
- `submit` 双 MD5 哈希、tokenValue 传递、成功标记登录、失败 HTTP 200、缺会话/空表单 400、上游异常 502；
- `content` 无会话 401、非白名单 400、按原 Content-Type 透传；
- `browse` 导航链接改 browse 前缀、资源改 content 前缀；
- `filter-options` 解析下拉并命中缓存。

## 关系

### 调用 / 引用

- `@fastify/cookie`、`fastify` — 测试应用与签名 cookie。
- `vitest` — 测试框架。
- `选课工具/server/src/proxy/session.ts` — 真实管理器 + mock 请求。
- `选课工具/server/src/routers/proxy.ts` — 被测路由。
- `选课工具/server/tests/proxy.helpers.ts` — mock 响应与 cookie 提取。

## 关键词

- Fastify `inject`，临时 cookie 目录，不联网。

## 被依赖

<!-- 无已知消费者 -->

