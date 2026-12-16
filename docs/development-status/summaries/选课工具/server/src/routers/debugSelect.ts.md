# 选课工具/server/src/routers/debugSelect.ts

## 功能

选课流程调试端点（任务 012 s5），对齐原 Python `routers/debug_select.py`：

- `GET /debug/step-by-step`：依次返回获取 tokenValue、fajhh、`checkInputCodeAndSubmit` 验证结果与 `waitingfor` 提交信息（JSON 或 redisKey/正文预览）。
- 不要求登录；缺少签名会话时创建并写入 `sid` cookie。
- 硬编码调试课程 `304065010_01`，行为与旧版一致；返回裸 `{steps}` 结构。
- 支持注入会话管理器与教务基地址。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — 教务基地址。
- `选课工具/server/src/lib/text.ts` — HTML 解码。
- `选课工具/server/src/scraper/courses.ts` — `ScraperClient` 类型。
- `选课工具/server/src/proxy/session.ts` — 默认会话管理器。
- `选课工具/server/src/routers/proxy.ts` — `ensureSessionId`。
- `cheerio` — token/fajhh/redisKey 解析。

### 被导入

- `选课工具/server/tests/routers.courses.test.ts` — 四步流程用例。

## 关键词

### 导出

- `debugSelectRoutes` — FastifyPluginAsync，接收 `{ manager?, baseUrl? }`
- 类型 `DebugSelectSessionManager` / `DebugSelectRoutesOptions`

## 被依赖

<!-- 无已知消费者 -->

