"""
请求转发器

负责将前端请求转发到教务系统：
- fetch_and_rewrite: 获取教务页面并重写 HTML
- forward_request: 转发表单 POST，跟随重定向，捕获 Cookie
- detect_login_success: 检测登录是否成功
"""

import logging
from typing import Optional
from urllib.parse import urljoin

import httpx

from config import settings
from proxy.rewriter import rewrite_html

logger = logging.getLogger(__name__)


class TooManyRedirects(Exception):
    """超出最大重定向次数"""
    pass


async def fetch_and_rewrite(
    client: httpx.AsyncClient,
    url: str,
) -> tuple[str, httpx.Response]:
    """
    获取教务页面并返回重写后的 HTML。

    Args:
        client: httpx 异步客户端
        url: 教务系统 URL

    Returns:
        (rewritten_html, response) 元组
    """
    response = await client.get(url, follow_redirects=False)
    response.raise_for_status()

    content_type = response.headers.get("content-type", "")
    if "text/html" in content_type or "text/plain" in content_type:
        rewritten = rewrite_html(response.text, str(response.url))
    else:
        rewritten = response.text

    return rewritten, response


async def forward_request(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    data=None,
    headers: Optional[dict] = None,
) -> tuple[str, int, dict, httpx.Response]:
    """
    转发请求到教务系统，跟随重定向，捕获 Cookie。

    Args:
        client: httpx 异步客户端
        method: HTTP 方法（POST/GET）
        url: 目标 URL
        data: POST 表单数据
        headers: 请求头

    Returns:
        (html, status_code, final_cookies, final_response)
    """
    req_headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/120.0.0.0 Safari/537.36"
        ),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    }
    if headers:
        req_headers.update(headers)

    current_url = url
    current_data = data
    redirect_count = 0

    while redirect_count < settings.MAX_REDIRECTS:
        if method.upper() in ("POST", "PUT", "PATCH") and current_data:
            response = await client.request(
                method.upper(),
                current_url,
                data=current_data,
                headers=req_headers,
                follow_redirects=False,
            )
        else:
            response = await client.request(
                "GET",
                current_url,
                headers=req_headers,
                follow_redirects=False,
            )

        # 捕获重定向中的 Cookie
        for cookie in response.cookies.jar:
            client.cookies.jar.set_cookie(cookie)

        status = response.status_code

        # 检测 30x 重定向
        if status in (301, 302, 303, 307, 308):
            location = response.headers.get("location")
            if not location:
                logger.warning("Redirect with no Location header, stopping")
                break

            current_url = urljoin(current_url, location)
            redirect_count += 1

            # 303 强制转换为 GET
            if status == 303:
                method = "GET"
                current_data = None

            logger.debug(
                "Redirect %d -> %s (status %d)", redirect_count, current_url, status
            )
            continue

        # 非重定向响应，判断是否 HTML
        content_type = response.headers.get("content-type", "")
        if "text/html" in content_type:
            rewritten = rewrite_html(response.text, str(response.url))
        else:
            rewritten = response.text

        return rewritten, status, dict(response.cookies), response

    # 超出重定向次数
    raise TooManyRedirects(
        f"Exceeded max redirects ({settings.MAX_REDIRECTS}) for {url}"
    )


def detect_login_success(
    response: httpx.Response,
    cookies: dict,
) -> bool:
    """
    检测登录是否成功。

    先做失败检测（优先级最高），再按正向指标判定。
    判定标准（任一满足且无失败标记即认为成功）：
    1. URL 离开认证域名，进入教务域名，且无 error 标记
    2. Cookie 中包含教务 session token
    3. 响应内容中包含选课/课表相关关键词
    """
    url_str = str(response.url)

    # ── 优先：检测明确失败标记 ──

    # 1. URL 仍在登录端点（未重定向走），说明登录失败
    _LOGIN_ENDPOINT_MARKERS = ["j_spring_security_check", "/login?"]
    for marker in _LOGIN_ENDPOINT_MARKERS:
        if marker in url_str:
            logger.debug("detect_login_success: URL still at login endpoint '%s'", marker)
            return False

    # 2. URL 包含失败参数
    _FAILURE_URL_MARKERS = [
        "errorCode=",       # errorCode=badCredentials 等
        "error=",           # 通用错误标记
        "login?error",      # 登录错误回跳
        "badCredentials",
        "login?fail",
    ]
    for marker in _FAILURE_URL_MARKERS:
        if marker in url_str:
            logger.debug("detect_login_success: URL contains failure marker '%s'", marker)
            return False

    # 3. 响应体包含登录表单 → 说明仍在登录页
    try:
        text = response.text
        _LOGIN_FORM_MARKERS = [
            'name="j_password"',
            'name="j_username"',
            'id="loginForm"',
            'j_spring_security_check',
        ]
        if any(marker in text for marker in _LOGIN_FORM_MARKERS):
            logger.debug("detect_login_success: body still contains login form")
            return False
    except Exception:
        pass

    # 4. 响应体中的失败提示文字
    try:
        text = response.text
        _FAILURE_BODY_MARKERS = [
            "用户名或密码不正确",
            "密码错误",
            "用户名错误",
            "账号或密码错误",
            "登录失败",
            "验证码错误",
            "badCredentials",
        ]
        if any(marker in text for marker in _FAILURE_BODY_MARKERS):
            logger.debug("detect_login_success: body contains failure marker")
            return False
    except Exception:
        pass

    # ── 正向检测 ──

    # 方法 1：检查 URL 是否离开认证域名，进入教务域名
    if not any(
        domain in url_str
        for domain in ["ua.scu.edu.cn", "sso.scu.edu.cn", "cas.scu.edu.cn"]
    ):
        if "zhjw.scu.edu.cn" in url_str:
            # 确认不在登录页（登录页也是 zhjw 域名）
            if "/login" not in url_str or url_str.rstrip("/").endswith("/student"):
                return True

    # 方法 2：检查 Cookie 中是否存在 session 类型 token
    for cookie_name in cookies:
        lower = cookie_name.lower()
        if any(
            token in lower
            for token in ["session", "token", "jsession", "sid", "auth"]
        ):
            return True

    # 方法 3：检查响应内容中是否包含选课关键词
    try:
        text = response.text
        keywords = ["选课", "我的课表", "已选课程", "课余量", "课程信息"]
        if any(kw in text for kw in keywords):
            return True
    except Exception:
        pass

    # ── 所有正向检测均未匹配，记录诊断信息 ──
    logger.warning(
        "detect_login_success: all checks failed — url=%s cookies=%s body_len=%d",
        url_str,
        list(cookies.keys()),
        len(response.text) if response.text else 0,
    )

    return False
