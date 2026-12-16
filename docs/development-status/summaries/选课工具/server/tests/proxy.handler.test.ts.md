# 选课工具/server/tests/proxy.handler.test.ts

## 功能

透明代理转发测试（任务 012 s2）：

- `forwardTransparent` 拼 URL、HTML 以 path 模式重写为同源路径；
- 非 HTML 资源以 Buffer 原样透传并保留 Content-Type；
- POST 方法与 Content-Type 透传；
- 上游异常映射为 502「代理请求失败」。

## 关系

### 调用 / 引用

- `vitest` — 测试框架。
- `选课工具/server/src/proxy/handler.ts` — 被测模块。
- `选课工具/server/src/proxy/session.ts` — mock 会话客户端。
- `选课工具/server/tests/proxy.helpers.ts` — mock 请求工具。

## 关键词

- mock 上游，不访问真实教务。

## 被依赖

<!-- 无已知消费者 -->

