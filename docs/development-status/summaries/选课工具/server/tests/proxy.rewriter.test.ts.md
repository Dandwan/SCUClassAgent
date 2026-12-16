# 选课工具/server/tests/proxy.rewriter.test.ts

## 功能

HTML URL 重写测试（任务 012 s2），fixtures 覆盖：

- 白名单域名与子域、非法地址；
- `pythonQuote` 对 `!'()*` 的编码；
- query/path 两种模式的 `rewriteUrl`，以及 data:/锚点/外部域名不改写；
- `rewriteHtml` 重写 href/src/action/data-src、跳过外部域与 data:、内联 `<style>` 与 `style` 属性 CSS `url(...)`；
- browse 属性前缀覆盖与透明代理 path 模式。

## 关系

### 调用 / 引用

- `vitest`、`cheerio` — 测试与结果解析。
- `选课工具/server/src/proxy/rewriter.ts` — 被测模块。

## 关键词

- 纯字符串测试，不访问网络。

## 被依赖

<!-- 无已知消费者 -->

