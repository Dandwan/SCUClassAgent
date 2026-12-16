# 选课工具/server/tests/lib.cookies.test.ts

## 功能

CookieJar 单元测试（任务 012 s2）：

- `parseSetCookie` 解析全部属性、Max-Age 优先于 Expires、host-only 默认路径、非法输入返回 null。
- 域名（自身/子域/host-only/空域）与路径边界匹配。
- CookieJar 按域名/路径组装请求头、同名覆盖、`Max-Age=0` 删除、过期不再回传、Secure 仅 https、JSON 往返与非法数据忽略。

## 关系

### 调用 / 引用

- `vitest` — 测试框架。
- `选课工具/server/src/lib/cookies.ts` — 被测模块。

## 关键词

- 全部为纯内存测试，不访问网络、不写磁盘。

## 被依赖

<!-- 无已知消费者 -->

