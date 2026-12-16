"""
FastAPI 应用入口

创建 FastAPI 实例，注册 CORS 中间件，挂载所有子路由，
提供 /api/health 健康检查端点。所有路由统一前缀 /api。

透明代理：所有非 /api/ 的请求自动转发到教务系统。
"""

import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, Response
from starlette.middleware.sessions import SessionMiddleware

from config import settings
from routers import proxy, schedule, courses, grab
from routers import plans, ai, ratings

# ── 日志配置 ──────────────────────────────────────────────────
logging.basicConfig(
    level=logging.DEBUG if settings.DEBUG else logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger(__name__)


# ── 会话清理后台任务 ─────────────────────────────────────────
_CLEANUP_INTERVAL = 300  # 每 5 分钟清理一次过期会话


async def _cleanup_loop():
    """后台定期清理过期教务会话和磁盘 cookie 文件"""
    from proxy.session import client_manager
    while True:
        await asyncio.sleep(_CLEANUP_INTERVAL)
        try:
            await client_manager.cleanup_expired()
        except Exception as e:
            logger.warning("Session cleanup failed: %s", e)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """应用生命周期：启动后台清理任务 + 启动时 Cookie 预验证"""
    cleanup_task = asyncio.create_task(_cleanup_loop())
    logger.info("Session cleanup task started (interval=%ds)", _CLEANUP_INTERVAL)

    from proxy.session import validate_on_startup
    startup_ok = await validate_on_startup()
    if startup_ok:
        logger.info("✅ STARTUP: 检测到有效 Cookie，跳过登录流程")
    else:
        logger.info("🔑 STARTUP: 未检测到有效 Cookie，需要重新登录")

    yield
    cleanup_task.cancel()
    try:
        await cleanup_task
    except asyncio.CancelledError:
        pass


app = FastAPI(
    title="SCU 选课工具",
    description="四川大学统一选课辅助工具后端",
    version="0.1.0",
    lifespan=lifespan,
)

# ── CORS 中间件 ──────────────────────────────────────────────
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── Session 中间件 ──────────────────────────────────────────
app.add_middleware(
    SessionMiddleware,
    secret_key=settings.SESSION_SECRET,
    max_age=None,
    same_site="lax",
)

# ── 挂载子路由 ──────────────────────────────────────────────
app.include_router(proxy.router, prefix="/api")
app.include_router(schedule.router, prefix="/api")
app.include_router(courses.router, prefix="/api")
app.include_router(plans.router, prefix="/api")
app.include_router(ai.router, prefix="/api")
app.include_router(ratings.router, prefix="/api")
# ── 调试路由 ──────────────────────────────────────────────
from routers import debug_select
app.include_router(debug_select.router, prefix="/api")
# ── 抢课路由 ──────────────────────────────────────────────
app.include_router(grab.router, prefix="/api")



@app.get("/api/health")
async def health():
    return {"status": "ok"}


# ── 透明代理：教务系统所有路径 ─────────────────────────────
# 所有非 /api/ 的请求都会被转发到教务系统。
# HTML 页面中的 URL 会被重写为同源路径，使 JS XHR/fetch 自然流经代理。

from urllib.parse import urlencode


async def _jw_proxy(path: str, request: Request, method: str = "GET"):
    """
    透明代理：将请求转发到教务系统，返回响应。
    提取 session_id，使用 httpx 客户端（含教务 cookies）转发。
    HTML 页面自动重写 URL，使所有请求保持在同一源下。
    """
    from proxy.session import client_manager
    from proxy.rewriter import is_domain_allowed, rewrite_html

    session_id = request.session.get("sid")
    if not session_id:
        import uuid
        session_id = str(uuid.uuid4())
        request.session["sid"] = session_id

    client = await client_manager.get_or_create(session_id)

    # 构建完整教务系统 URL
    target_url = f"{settings.JW_BASE_URL}{path}"
    if request.query_params:
        target_url += f"?{urlencode(request.query_params)}"

    if not is_domain_allowed(target_url):
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": "不允许的目标域名"},
        )

    try:
        body = await request.body()
        req_headers = {}
        if body and request.headers.get("content-type"):
            req_headers["Content-Type"] = request.headers["content-type"]

        response = await client.request(
            method,
            target_url,
            content=body or None,
            headers=req_headers or None,
            follow_redirects=True,
        )

        # HTML 响应 → 重写 URL，使所有资源/链接/表单保持在同一源下
        content_type = response.headers.get("content-type", "")
        if "text/html" in content_type:
            rewritten = rewrite_html(
                response.text,
                str(response.url),
                default_prefix="/",
                use_path=True,
            )
            return HTMLResponse(content=rewritten, status_code=response.status_code)

        # 非 HTML 内容原样返回
        return Response(
            content=response.content,
            media_type=content_type or "application/octet-stream",
            status_code=response.status_code,
        )

    except Exception as e:
        logger.error("JW proxy failed: %s %s — %s", method, target_url, e)
        return JSONResponse(
            status_code=502,
            content={"success": False, "error": "代理请求失败"},
        )


@app.api_route("/{path:path}", methods=["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS", "HEAD"])
async def jw_transparent_proxy(path: str, request: Request):
    """
    透明代理 catch-all：所有未被 API 路由匹配的请求转发到教务系统。
    例如：
      GET  /                          → GET  http://zhjw.scu.edu.cn/
      GET  /main/academicInfo         → GET  http://zhjw.scu.edu.cn/main/academicInfo
      POST /student/courseSelect/xxx  → POST http://zhjw.scu.edu.cn/student/courseSelect/xxx
    """
    return await _jw_proxy(f"/{path}", request, method=request.method)
