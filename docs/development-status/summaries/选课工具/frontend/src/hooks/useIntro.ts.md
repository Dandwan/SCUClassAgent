# frontend/src/hooks/useIntro.ts

## 功能

启动弹窗状态 Hook（任务 011 s5 新增）。App 挂载时只请求一次 `GET /api/intro/status`，返回 `{show, dismiss}`；`show` 为真时由 App 挂载 `IntroModal`。

使用模块级 Promise 缓存 `introStatusPromise`：React StrictMode 双挂载 effect 也只产生一次网络请求，避免第二次请求拿到 `show: false` 导致弹窗闪烁。请求失败按 `false` 降级，不阻塞页面。不使用 localStorage / sessionStorage：「只弹一次」完全由后端进程内存决定，重启后端后恢复展示。

`dismiss()` 只把本地 `show` 置为 `false`，不再请求后端。

## 关系

### 调用 / 引用

- `api/client.ts` — `fetchIntroStatus()`

### 被导入

- `App.tsx` — 根组件调用并挂载 `IntroModal`

## 关键词

### 函数

- `useIntro()` — 返回 `{show: boolean, dismiss: () => void}`
- `loadIntroStatus()` — 模块级 Promise 缓存的一次性状态请求

## 被依赖

<!-- 无已知消费者 -->

