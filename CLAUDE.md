# SCU 选课工具

四川大学统一选课辅助工具 — 带浏览器 UI 的一体化选课工具，可作为桌面托盘应用常驻后台。

- 技术栈：Node.js 22 + TypeScript + Fastify 服务端，React 19 + Vite 前端，Electron 托盘壳。
- 启动与打包方式、环境变量、数据目录说明见 `README.md`。
- 服务端代码在仓库根目录的 `server/`，前端在 `frontend/`，桌面壳在 `desktop/`，构建与运行命令均在根目录执行，无需 `cd` 子目录。
