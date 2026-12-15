"""
反向代理处理器 — 向后兼容门面模块

为保持现有引用代码正常工作，此模块从 rewriter 和 forwarder
子模块重新导出所有公共函数。
"""

from proxy.rewriter import is_domain_allowed, rewrite_url, rewrite_html
from proxy.forwarder import (
    TooManyRedirects,
    fetch_and_rewrite,
    forward_request,
    detect_login_success,
)

__all__ = [
    "is_domain_allowed",
    "rewrite_url",
    "rewrite_html",
    "TooManyRedirects",
    "fetch_and_rewrite",
    "forward_request",
    "detect_login_success",
]
