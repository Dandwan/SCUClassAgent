# frontend/src/pages/SettingsPage.tsx

## 功能

AI 上游设置页（任务 006 s5 新增），位于受保护路由 `/settings`。

- 列表展示多个 OpenAI 兼容上游：名称、模型、base_url、是否已启用、`has_api_key` 状态，以及该上游的连接测试结果。
- 支持新增、编辑、删除、启用（同一时间单个启用）与「测试连接」；测试调用后端最小 chat/tools 探测，展示是否支持原生 tools、延迟与错误信息。
- 新增/编辑表单字段：名称、Base URL、模型、API Key。Key 使用 password 输入，提交后清空且不再回显；编辑时不填表示保持原 Key。
- 页面顶部说明 Key 由后端加密保存在本机、页面不回显，测试 Key 不应提交到代码或文档。

## 关系

### 调用 / 引用

- `hooks/useAi.ts` — `useAiProviders` 与新增/更新/删除/启用/测试 mutation
- `api/client.ts` — `AiProvider`、`AiProviderTestResult` 类型
- `react-router-dom` — `Link` 返回 `/plans`

### 被导入

- `App.tsx` — 挂载在受保护路由 `/settings`

## 关键词

### 组件

- `SettingsPage` — 页面主体
- `TestResultLine` — 单条连接测试结果展示

### 状态与操作

- `form` / `editingId` / `message` / `testResults` / `testingId`
- `startCreate` / `startEdit` / `handleSubmit`
- `handleDelete` / `handleActivate` / `handleTest`

## 被依赖

- `App.tsx` — 挂载 `/settings` 路由

## 审查收尾（s6）

- Base URL 占位提示改为「不带 /chat/completions」，减少上游配置误解。

## 任务 010 s6 / s10（三页签与评价数据）

- 三页签：AI 上游 / 模拟课表分析 / 评价数据；URL `?tab=ai|plan|ratings` 定位。
- AI 上游保留 CRUD/启用/测试/Key 不回显；分析设置迁移 12 节作息、换校区用时、睡眠/午觉参数并以服务端最新设置为底合并保存。
- 评价数据页签接 status/import/toggle/delete：状态/统计/生成导入时间、zip 上传、启停、删除二次确认、错误提示；成功后失效评价 query。

## 任务 012 s10（网络访问页签）

- 新增第四个页签「网络访问」（`?tab=network`），`SettingsTab` 与 `isSettingsTab` 同步扩展。
- `NetworkPanel` 读取 `fetchNetworkSettings()` 并展示「允许局域网访问」开关（默认关）；切换调用 `updateNetworkSettings()`，成功/失败显示 banner，切换中禁用开关。
- 说明默认仅监听 `127.0.0.1`、开启后同网段可访问、安全风险与失败自动回滚；复用既有 `.card`/`.switch`/`.banner`/`.security-banner`/`.note` 样式，不改其它页签与页面布局。
