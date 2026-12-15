"""
URL 重写器

负责将教务系统 HTML 中的 URL 重写为代理路径。
处理标签属性（action/href/src）和内联 CSS url() 中的 URL。

支持两种重写模式：
1. query 模式（默认）：将 URL 编码后拼接前缀，如 /api/proxy/content?url=xxx
2. path 模式（use_path=True）：直接取 URL 路径部分，如 /assets/css/style.css
   — 用于透明代理（catch-all），页面和资源都在同一个源下
"""

import logging
import re
from typing import Optional
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup

from config import settings

logger = logging.getLogger(__name__)

# 需要改写 URL 的 HTML 属性
_ATTRS_TO_REWRITE = {"action", "href", "src", "data-url", "data-src"}

# 不改写 URL 的标签
# 注意：script 标签的 src 需要被改写，否则在代理页面中 JS 无法加载
_TAGS_NO_REWRITE = set()

# CSS URI 模式：url(...)
_CSS_URL_PATTERN = re.compile(r'url\(["\']?(?!data:)([^"\'\)]+)["\']?\)')


def is_domain_allowed(url: str) -> bool:
    """检查 URL 是否在允许的教务系统域名范围内"""
    parsed = urlparse(url)
    hostname = parsed.hostname
    if not hostname:
        return False
    return any(
        hostname == allowed or hostname.endswith("." + allowed)
        for allowed in settings.JW_ALLOWED_DOMAINS
    )


def rewrite_url(
    raw_url: str,
    page_url: str,
    proxy_prefix: str = "/api/proxy/content?url=",
    use_path: bool = False,
) -> Optional[str]:
    """
    将教务系统 URL 重写为代理 URL。

    Args:
        raw_url: 原始 URL（可能相对/绝对）
        page_url: 当前页面的完整 URL（用于解析相对路径）
        proxy_prefix: 代理 URL 前缀（query 模式下使用）
        use_path: 是否使用 path 模式（透明代理）。True 时直接返回 URL 路径部分。

    Returns:
        重写后的 URL，若无需改写则返回 None
    """
    if not raw_url or raw_url.startswith("data:") or raw_url.startswith("#"):
        return None

    # 解析为绝对 URL
    absolute = urljoin(page_url, raw_url)
    parsed = urlparse(absolute)

    # 检查是否在允许域内
    if not is_domain_allowed(absolute):
        return None

    if use_path:
        # path 模式：返回 URL 的路径 + 查询参数（透明代理用）
        result = parsed.path or "/"
        if parsed.query:
            result += "?" + parsed.query
        if parsed.fragment:
            result += "#" + parsed.fragment
        return result

    # query 模式（默认）：用编码后的 URL 拼接代理前缀
    from urllib.parse import quote
    encoded = quote(absolute, safe="")
    return proxy_prefix + encoded


def _should_rewrite_tag(tag_name: str) -> bool:
    """判断是否应该改写该标签内的 URL"""
    return tag_name.lower() not in _TAGS_NO_REWRITE


def rewrite_html(
    html: str,
    base_url: str,
    attr_prefixes: Optional[dict[str, str]] = None,
    default_prefix: str = "/api/proxy/content?url=",
    use_path: bool = False,
) -> str:
    """
    重写 HTML 文档中的所有可改写 URL。

    Args:
        html: 原始 HTML 字符串
        base_url: 当前页面的完整 URL（用于解析相对路径）
        attr_prefixes: 按属性类型覆盖代理前缀。
                      例如 {"href": "/api/proxy/browse?url=", "action": "/api/proxy/browse?url="}
                      未指定的属性使用 default_prefix。
        default_prefix: 默认代理前缀（用于所有未在 attr_prefixes 中覆盖的属性）
        use_path: 是否使用 path 模式（所有属性统一提取路径，适用于透明代理）

    Returns:
        重写后的 HTML 字符串
    """
    soup = BeautifulSoup(html, "html.parser")
    _attr_prefixes = attr_prefixes or {}

    for tag in soup.find_all(True):
        tag_name = tag.name.lower()
        if not _should_rewrite_tag(tag_name):
            continue

        for attr in _ATTRS_TO_REWRITE:
            raw = tag.get(attr)
            if not raw:
                continue
            prefix = _attr_prefixes.get(attr, default_prefix)
            rewritten = rewrite_url(raw.strip(), base_url, proxy_prefix=prefix, use_path=use_path)
            if rewritten:
                tag[attr] = rewritten

    # 处理内联 CSS 中的 url(...)
    for style_tag in soup.find_all("style"):
        if style_tag.string:

            def _css_replacer(m, _page_url=base_url, _up=use_path):
                inner = m.group(1)
                rewritten = rewrite_url(inner.strip("'\""), _page_url, use_path=_up)
                if rewritten:
                    return f'url("{rewritten}")'
                return m.group(0)

            style_tag.string = _CSS_URL_PATTERN.sub(
                _css_replacer, str(style_tag.string)
            )

    for tag in soup.find_all(True, style=True):
        style_val = tag.get("style") or ""
        if _CSS_URL_PATTERN.search(style_val):

            def _attr_css_replacer(m, _page_url=base_url, _up=use_path):
                inner = m.group(1)
                rewritten = rewrite_url(inner.strip("'\""), _page_url, use_path=_up)
                if rewritten:
                    return f'url("{rewritten}")'
                return m.group(0)

            tag["style"] = _CSS_URL_PATTERN.sub(_attr_css_replacer, style_val)

    return str(soup)
