# frontend/index.html

## 功能

前端 SPA 的 HTML 入口：声明 UTF-8、`/favicon.svg` 图标与响应式 viewport，提供挂载点 `#root`，并以 ES module 加载 `src/main.tsx`。开发态由 Vite 注入，构建后由服务端静态资源路由返回。

## 关系

### 调用 / 引用

- `frontend/src/main.tsx` — 应用启动入口脚本

## 关键词

### 配置

- `#root` — React 挂载点
- `/favicon.svg` — 站点图标

## 被依赖

<!-- 无已知消费者 -->

