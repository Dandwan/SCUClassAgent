# SCU 统一选课工具

四川大学统一选课辅助工具 — 带浏览器 UI 的一体化选课工具，提供登录、课表获取、课程筛选、一键选课等完整功能。

## 技术栈

| 层级 | 技术 |
|------|------|
| 后端框架 | Python FastAPI |
| 前端框架 | React 19 + TypeScript |
| 构建工具 | Vite |
| 数据缓存 | @tanstack/react-query |
| 会话管理 | starlette SessionMiddleware |
| 页面代理 | httpx + BeautifulSoup |

## 目录结构

```
选课工具/
├── backend/                    # FastAPI 后端
│   ├── config.py              # 配置管理（环境变量）
│   ├── main.py                # 应用入口
│   ├── requirements.txt       # Python 依赖
│   ├── proxy/                 # 会话管理与反向代理
│   │   ├── session.py         # Cookie 管理
│   │   └── handler.py         # 代理重写/转发
│   ├── models/
│   │   └── schemas.py         # Pydantic 数据模型
│   ├── scraper/
│   │   ├── courses.py         # 可选课程爬取器
│   │   └── schedule.py        # 课表爬取器
│   └── routers/
│       ├── proxy.py           # 代理路由
│       ├── schedule.py        # 课表 API
│       └── courses.py         # 课程 API
├── frontend/                   # React 前端
│   └── src/
│       ├── api/client.ts      # API 客户端
│       ├── hooks/             # React Hooks
│       ├── pages/             # 页面组件
│       └── components/        # 公共组件
└── README.md
```

## 快速开始

### 环境要求

- Python 3.10+
- Node.js 18+
- 四川大学教务系统账号

### 后端启动

```bash
# 安装依赖
cd 选课工具/backend
pip install -r requirements.txt

# 启动服务（默认 8000 端口）
python -m uvicorn main:app --host 0.0.0.0 --port 8000
```

### 前端启动

```bash
cd 选课工具/frontend
npm install
npm run dev -- --port 3456
```

### 访问

浏览器打开 `http://localhost:3456`，使用四川大学统一身份认证登录。

## 功能说明

### 当前实现
- ✅ 教务系统反向代理登录（iframe + 轮询检测）
- ✅ 课表获取与展示（周视图/列表视图）
- ✅ 可选课程浏览与筛选（关键词、校区、冲突排除）
- ✅ 课程详细信息卡片展示

### 待实现
- 🔄 选课提交（选课按钮目前为 disabled 状态）
- 🔄 选课概率计算
- 🔄 教师评分展示
- 🔄 冲突检测优化

## 配置

通过环境变量配置：

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `JW_BASE_URL` | `http://zhjw.scu.edu.cn` | 教务系统基地址 |
| `PLAN_CODE` | `2025-2026-2-1` | 学期代码 |
| `HOST` | `0.0.0.0` | 后端监听地址 |
| `PORT` | `8000` | 后端监听端口 |
| `PROXY_TIMEOUT` | `30` | 代理请求超时（秒） |
| `DEBUG` | `false` | 调试模式 |

## 已知限制

- 教务系统使用 Cookie 认证，目前无公开 API 文档
- 选课功能需后续从教务前端逆向 API 实现
- 若教务系统使用 `X-Frame-Options: DENY`，登录页 iframe 嵌入将失败（可回退手动 Cookie 方案）
