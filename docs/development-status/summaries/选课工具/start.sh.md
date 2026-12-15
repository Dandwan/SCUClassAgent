# start.sh

## 功能

一键启动脚本。依次激活 `scu_class` conda 环境、检查后端依赖、释放后端/前端端口，然后以 `0.0.0.0` 监听启动 uvicorn 与 Vite 开发服务器；两者健康检查通过后打印本机与局域网访问地址，最后 `wait` 保持前台运行，Ctrl+C 触发 cleanup 同时停止前后端。

## 关系

### 调用 / 引用

- `backend/main.py` — 通过 `python -m uvicorn main:app` 启动
- `frontend/package.json` — 通过 `npm run dev` 启动 Vite

### 配置

- 环境变量 `BACKEND_PORT`（默认 8000）、`FRONTEND_PORT`（默认 3456）覆盖端口。
- 局域网地址取自默认路由的源 IPv4（`ip -4 route get 1.1.1.1`）。

## 关键词

### 变量

- `BACKEND_PORT` / `FRONTEND_PORT` — 监听端口
- `LAN_IP` — 启动摘要中展示的局域网地址

## 被依赖

<!-- 无已知消费者 -->

