"""
代理路由 — 教务系统反向代理端点

提供反向代理登录流程：
- GET /api/proxy/login-html — 返回 JSON 包裹的重写登录页 HTML（用于内联渲染）
- GET /api/proxy/login — 返回重写后的登录页面 HTML（兜底端点）
- POST /api/proxy/submit — 提交登录表单，跟随重定向，捕获 Cookie（统一返回 JSON）
- GET /api/proxy/content — 通用代理资源（CSS/JS/图片）
- GET /api/proxy/browse — 代理浏览教务页面（导航链接重写为 /api/proxy/browse 保持代理链）
- GET /api/proxy/status — 登录状态查询
- GET /api/proxy/filter-options — 返回筛选选项（院系/类别等，从教务页面动态解析）
"""

import hashlib
import logging
import time
from typing import Any

from fastapi import APIRouter, Body, Request, Response
from fastapi.responses import HTMLResponse, JSONResponse

from config import settings
from proxy.forwarder import fetch_and_rewrite, forward_request, TooManyRedirects, detect_login_success
from proxy.session import (
    client_manager,
    save_cookies,
    is_logged_in,
    set_logged_in,
)

logger = logging.getLogger(__name__)
router = APIRouter()

# ── 筛选选项全局缓存 ──────────────────────────────────────────
_filter_options_cache: dict = {"timestamp": 0, "data": None}
_FILTER_CACHE_TTL = 1800  # 30 分钟


# ── 密码哈希工具 ────────────────────────────────────────────────

def _md5(text: str) -> str:
    """计算字符串的 MD5 哈希（小写十六进制）。"""
    return hashlib.md5(text.encode("utf-8")).hexdigest()


def _md5_with_ver(text: str, ver: str) -> str:
    """模拟教务 md5.min.js 的 hex_md5(string, ver)。

    ver 非空时在字符串末尾追加 "{ver}"；特殊值 "v6" 映射为教务盐值
    "{Urp602019}"。ver 为空字符串时直接哈希原文。
    """
    if ver:
        text = f"{text}{{{'Urp602019' if ver == 'v6' else ver}}}"
    return _md5(text)


def _hash_jw_password(raw_password: str, token: str) -> str:
    """
    按教务登录页当前 login.js 的 encodePass() 对密码做哈希：

        hex_md5(hex_md5(pwd, 'v6'), token) + '*' + hex_md5(hex_md5(pwd, ''), token)

    其中 hex_md5(s, ver) 会追加 "{" + (ver === 'v6' ? 'Urp602019' : ver) + "}"，
    token 为登录表单 tokenValue 隐藏字段的值。缺少 token 时按空 ver 处理，
    退化为两次加盐/明文 MD5。
    """
    part1 = _md5_with_ver(_md5_with_ver(raw_password, "v6"), token)
    part2 = _md5_with_ver(_md5_with_ver(raw_password, ""), token)
    return f"{part1}*{part2}"


@router.get("/proxy/login-html")
async def proxy_login_html(request: Request):
    """获取教务登录页的 HTML，以 JSON 包裹返回。

    前端通过此端点获取内联渲染所需的 HTML 字符串。
    """
    session_id = request.session.get("sid")
    if not session_id:
        import uuid
        session_id = str(uuid.uuid4())
        request.session["sid"] = session_id

    login_url = f"{settings.JW_BASE_URL}/login"

    try:
        client = await client_manager.get_or_create(session_id)
        rewritten, response = await fetch_and_rewrite(client, login_url)

        # 捕获 Cookie
        await save_cookies(session_id, response)

        return JSONResponse(content={"html": rewritten}, status_code=200)

    except Exception as e:
        logger.error("Failed to fetch login page: %s", e)
        return JSONResponse(
            status_code=502,
            content={"success": False, "error": "教务系统暂时无法访问"},
        )


@router.get("/proxy/login")
async def proxy_login(request: Request):
    """触发登录流程，返回重写后的登录页面 HTML（兜底端点）。"""
    session_id = request.session.get("sid")
    if not session_id:
        import uuid
        session_id = str(uuid.uuid4())
        request.session["sid"] = session_id

    # 登录页 URL
    login_url = f"{settings.JW_BASE_URL}/login"

    try:
        client = await client_manager.get_or_create(session_id)
        rewritten, response = await fetch_and_rewrite(client, login_url)

        # 捕获 Cookie
        await save_cookies(session_id, response)

        return HTMLResponse(content=rewritten, status_code=200)

    except Exception as e:
        logger.error("Failed to fetch login page: %s", e)
        return JSONResponse(
            status_code=502,
            content={"success": False, "error": "教务系统暂时无法访问"},
        )


@router.post("/proxy/submit")
async def proxy_submit(request: Request, data: dict[str, Any] = Body(...)):
    """提交登录表单，跟随重定向，捕获 Cookie。

    接收前端从教务原始表单收集的所有字段（透传模式），
    自动检测密码字段并做 MD5 加盐哈希，转发到教务系统。
    """
    session_id = request.session.get("sid")
    if not session_id:
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": "缺少会话标识，请先访问登录页面"},
        )

    if not data:
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": "表单数据为空"},
        )

    # ── 日志：记录接收的字段名（不记录值） ──
    field_names = list(data.keys())
    logger.info(
        "[login] session=%s fields=%s",
        session_id[:8], field_names,
    )

    # ── 密码哈希处理 ──
    # 查找字段名中包含 "password" 的字段（不区分大小写）
    password_field = None
    for key in data:
        if "password" in key.lower():
            password_field = key
            break

    if password_field:
        raw_pwd = data[password_field]
        if raw_pwd:
            token_value = str(data.get("tokenValue", "") or "")
            data[password_field] = _hash_jw_password(raw_pwd, token_value)
            logger.debug(
                "[login] session=%s hashed field=%s (len=%d, token=%s)",
                session_id[:8], password_field, len(raw_pwd),
                "yes" if token_value else "no",
            )

    # ── 转发到教务系统登录端点 ──
    login_url = f"{settings.JW_BASE_URL}/j_spring_security_check"
    logger.info("[login] session=%s posting to %s", session_id[:8], login_url)

    # 每次登录先清理旧的 cookie 文件
    await client_manager.delete_all_cookies()

    client = await client_manager.get_or_create(session_id)

    try:
        rewritten, status, cookies, response = await forward_request(
            client=client,
            method="POST",
            url=login_url,
            data=data,
        )

        logger.info(
            "[login] session=%s response_status=%d url=%s",
            session_id[:8], status, str(response.url),
        )

        # 保存 Cookie
        await save_cookies(session_id, response)

        # 检测登录是否成功
        login_ok = detect_login_success(response, cookies)
        if login_ok:
            await set_logged_in(session_id, True)
            logger.info("[login] session=%s SUCCESS", session_id[:8])
            return JSONResponse(content={"success": True}, status_code=200)
        else:
            logger.info(
                "[login] session=%s FAILED status=%d url=%s",
                session_id[:8], status, str(response.url),
            )
            return JSONResponse(
                status_code=200,
                content={"success": False, "error": "登录失败，请检查用户名和密码"},
            )

    except TooManyRedirects as e:
        logger.error("[login] session=%s TooManyRedirects: %s", session_id[:8], e)
        return JSONResponse(
            status_code=502,
            content={"success": False, "error": "教务系统登录重定向过多，请稍后重试"},
        )
    except Exception as e:
        logger.error("[login] session=%s exception: %s", session_id[:8], e)
        return JSONResponse(
            status_code=502,
            content={"success": False, "error": "登录请求失败，教务系统暂时无法访问"},
        )


@router.get("/proxy/content")
async def proxy_content(url: str, request: Request):
    """通用代理：转发对教务资源（CSS/JS/图片）的请求。"""
    # SSRF 防护：验证 URL 在白名单域名内
    from proxy.rewriter import is_domain_allowed
    if not is_domain_allowed(url):
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": "不允许的目标域名"},
        )

    session_id = request.session.get("sid")
    if not session_id:
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    client = await client_manager.get_or_create(session_id)

    try:
        response = await client.get(url)

        # 转发原始 Content-Type
        content_type = response.headers.get("content-type", "text/plain")

        return Response(
            content=response.content,
            media_type=content_type,
            status_code=response.status_code,
        )
    except Exception as e:
        logger.error("Proxy content request failed: url=%s, error=%s", url, e)
        return JSONResponse(
            status_code=502,
            content={"success": False, "error": "代理请求失败"},
        )


@router.get("/proxy/browse")
async def proxy_browse(url: str, request: Request):
    """
    代理浏览教务系统页面。

    返回重写后的 HTML，其中：
    - 导航链接 (href/action) → /api/proxy/browse?url= （保持浏览体验）
    - 资源链接 (src/data-url) → /api/proxy/content?url= （正常加载资源）

    此端点设计用于在新标签页中打开，让用户可以通过代理同时使用
    选课工具和教务系统网页端。
    """
    # SSRF 防护：验证 URL 在白名单域名内
    from proxy.rewriter import is_domain_allowed, rewrite_html
    if not is_domain_allowed(url):
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": "不允许的目标域名"},
        )

    session_id = request.session.get("sid")
    if not session_id:
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    client = await client_manager.get_or_create(session_id)

    try:
        response = await client.get(url, follow_redirects=False)

        # 检测是否需要跟随重定向（如 /student 重定向到 /student/）
        if response.status_code in (301, 302, 303, 307, 308):
            location = response.headers.get("location")
            if location:
                from urllib.parse import urljoin
                redirect_url = urljoin(url, location)
                response = await client.get(redirect_url, follow_redirects=False)

        # 判断是否为 HTML 内容
        content_type = response.headers.get("content-type", "")
        if "text/html" in content_type or "text/plain" in content_type:
            # 使用浏览模式重写 HTML：
            # - href/action → /api/proxy/browse?url= （保持导航经代理）
            # - src/css → /api/proxy/content?url= （默认，不覆盖）
            rewritten = rewrite_html(
                response.text,
                str(response.url),
                attr_prefixes={
                    "href": "/api/proxy/browse?url=",
                    "action": "/api/proxy/browse?url=",
                },
            )
            return HTMLResponse(content=rewritten, status_code=200)

        # 非 HTML 内容（JS/JSON 等），原样返回
        return Response(
            content=response.content,
            media_type=content_type,
            status_code=response.status_code,
        )

    except Exception as e:
        logger.error("Browse proxy request failed: url=%s, error=%s", url, e)
        return JSONResponse(
            status_code=502,
            content={"success": False, "error": "代理浏览请求失败"},
        )


@router.get("/proxy/status")
async def proxy_status(request: Request):
    """返回当前用户的登录状态。

    如果尚未分配 session_id 会立即创建，并触发 get_or_create
    以便从磁盘加载启动时验证通过的 cookie。
    """
    session_id = request.session.get("sid")
    if not session_id:
        import uuid
        session_id = str(uuid.uuid4())
        request.session["sid"] = session_id
        # 强制创建客户端，触发 startup cookie 加载
        await client_manager.get_or_create(session_id)

    logged_in = await is_logged_in(session_id)
    return {"logged_in": logged_in}


# ── 筛选选项获取 ──────────────────────────────────────────────

async def _get_filter_options(request: Request) -> dict:
    """
    从教务选课页面动态获取筛选下拉选项。

    解析自由选课页面的 <select> 元素，提取所有 option 的 code-name 对。
    结果全局缓存 30 分钟。

    返回格式: {departments: [{code, name}], categories: [{code, name}], categories2: [{code, name}]}
    """
    global _filter_options_cache

    now = time.time()
    if _filter_options_cache["data"] is not None:
        if now - _filter_options_cache["timestamp"] < _FILTER_CACHE_TTL:
            return _filter_options_cache["data"]

    session_id = request.session.get("sid")
    if not session_id:
        return _hardcoded_filter_options()

    try:
        client = await client_manager.get_or_create(session_id)

        # 从自由选课页面获取院系、类别下拉
        free_url = f"{settings.JW_BASE_URL}/student/courseSelect/freeCourse/index"
        # 尝试带参数
        free_resp = await client.get(free_url, params={"fajhh": "", "fj": "0"})
        free_html = free_resp.text

        from bs4 import BeautifulSoup
        soup = BeautifulSoup(free_html, "html.parser")

        result: dict = {
            "departments": [],
            "categories": [],
            "categories2": [],
            "campuses": [],
        }

        # 解析每个 <select>
        for sel in soup.find_all("select"):
            sid = sel.get("id", "") or sel.get("name", "")
            options = []
            for opt in sel.find_all("option"):
                val = opt.get("value", "")
                text = opt.get_text(strip=True)
                if val:
                    options.append({"code": val, "name": text})

            if sid == "kkxsh":
                result["departments"] = options
            elif sid == "kclbdm":
                result["categories"] = options
            elif sid == "kclbdm2":
                result["categories2"] = options
            elif sid == "xqh" and len(options) > len(result["campuses"]):
                result["campuses"] = options

        # 如果自由选课页面没有校区选项，从方案选课获取
        if not result["campuses"]:
            plan_url = f"{settings.JW_BASE_URL}/student/courseSelect/planCourse/index"
            plan_resp = await client.get(plan_url)
            plan_soup = BeautifulSoup(plan_resp.text, "html.parser")
            for sel in plan_soup.find_all("select"):
                sid = sel.get("id", "") or sel.get("name", "")
                if sid == "xqh":
                    result["campuses"] = [
                        {"code": opt.get("value", ""), "name": opt.get_text(strip=True)}
                        for opt in sel.find_all("option") if opt.get("value")
                    ]
                    break

        # 检查有效性
        if not result["departments"] and not result["categories"]:
            logger.warning("Filter options parsing returned empty, using fallback")
            return _hardcoded_filter_options()

        # 更新缓存
        _filter_options_cache = {"timestamp": now, "data": result}
        logger.info(
            "Filter options refreshed: depts=%d cats=%d cats2=%d campuses=%d",
            len(result["departments"]), len(result["categories"]),
            len(result["categories2"]), len(result["campuses"]),
        )
        return result

    except Exception as e:
        logger.warning("Failed to parse filter options from教务: %s, using fallback", e)
        if _filter_options_cache["data"] is not None:
            return _filter_options_cache["data"]
        return _hardcoded_filter_options()


def _hardcoded_filter_options() -> dict:
    """
    硬编码的默认筛选选项（紧急兜底）。

    仅当教务页面解析失败且无缓存时使用。
    """
    logger.warning("Using hardcoded filter options as fallback")
    return {
        "departments": [
            {"code": "101", "name": "艺术学院"}, {"code": "102", "name": "经济学院"},
            {"code": "103", "name": "法学院"}, {"code": "104", "name": "文学与新闻学院"},
            {"code": "105", "name": "外国语学院"}, {"code": "201", "name": "数学学院"},
            {"code": "202", "name": "物理学院"}, {"code": "203", "name": "化学学院"},
            {"code": "204", "name": "生命科学学院"}, {"code": "205", "name": "电子信息学院"},
            {"code": "300", "name": "高分子科学与工程学院"}, {"code": "301", "name": "材料科学与工程学院"},
            {"code": "302", "name": "机械工程学院"}, {"code": "888", "name": "体育学院"},
        ],
        "categories": [
            {"code": "0", "name": "国家统一课"}, {"code": "1", "name": "校级公共课"},
            {"code": "2", "name": "文化素质公选课"}, {"code": "700", "name": "通识模块-人文与艺术"},
            {"code": "701", "name": "通识模块-自然与科技"}, {"code": "702", "name": "通识模块-生命与健康"},
            {"code": "703", "name": "通识模块-智慧与交叉"}, {"code": "704", "name": "通识模块-责任与视野"},
            {"code": "705", "name": "通识教育先导课程"}, {"code": "799", "name": "其它"},
        ],
        "categories2": [
            {"code": "1", "name": "跨学科交叉课程"}, {"code": "2", "name": "项目制课程"},
            {"code": "3", "name": "跨学科交叉-项目制课程"}, {"code": "4", "name": "通识核心课"},
            {"code": "5", "name": "美育课程"}, {"code": "6", "name": "通识核心课+美育课程"},
        ],
        "campuses": [
            {"code": "01", "name": "望江"}, {"code": "03", "name": "江安"}, {"code": "02", "name": "华西"},
        ],
    }


@router.get("/proxy/filter-options")
async def proxy_filter_options(request: Request):
    """
    返回筛选选项（院系、课程类别、二级类别、校区）。

    数据从教务选课页面 <select> 元素动态解析，30 分钟缓存。
    所有编号均实时获取，不硬编码。
    """
    try:
        options = await _get_filter_options(request)
        return JSONResponse(content={"success": True, "data": options})
    except Exception as e:
        logger.error("Failed to get filter options: %s", e)
        return JSONResponse(
            status_code=502,
            content={
                "success": False,
                "error": "筛选选项获取失败",
                "data": _hardcoded_filter_options(),
            },
        )
