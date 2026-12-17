# frontend/src/components/ErrorBoundary.tsx

## 功能

React 类组件错误边界：通过 `getDerivedStateFromError` 在子组件渲染抛错时切换到错误态并渲染 `fallback`（缺省渲染 `null`），`componentDidCatch` 只把错误与组件栈写入 `console.error`，避免整页白屏；正常时原样渲染 `children`。

## 关键词

### 配置

- `props.fallback` — 自定义降级内容
- `state.hasError` — 是否已捕获错误

## 被依赖

<!-- 无已知消费者 -->

