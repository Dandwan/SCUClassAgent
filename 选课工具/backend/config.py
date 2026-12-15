"""
配置模块 — 集中管理所有配置项

使用 pydantic-settings 从环境变量读取配置，提供合理默认值。
严禁硬编码配置值散布到其他文件中。
"""

from dataclasses import dataclass, field
import os


@dataclass
class Settings:
    # 教务系统基地址
    JW_BASE_URL: str = field(
        default_factory=lambda: os.getenv("JW_BASE_URL", "http://zhjw.scu.edu.cn")
    )
    # 统一认证域名列表（含教务域名）
    JW_ALLOWED_DOMAINS: list = field(default_factory=lambda: [
        "zhjw.scu.edu.cn",
        "ua.scu.edu.cn",
        "sso.scu.edu.cn",
    ])
    # 当前学期 planCode
    PLAN_CODE: str = field(
        default_factory=lambda: os.getenv("PLAN_CODE", "2026-2027-1-1")
    )
    # 后端监听地址
    HOST: str = field(default_factory=lambda: os.getenv("HOST", "0.0.0.0"))
    PORT: int = field(
        default_factory=lambda: int(os.getenv("PORT", "8000"))
    )
    # CORS 允许的前端地址（开发环境）
    CORS_ORIGINS: list = field(default_factory=lambda: [
        "http://localhost:3456",
        "http://localhost:5173",
        "http://127.0.0.1:3456",
        "http://127.0.0.1:5173",
    ])
    # 代理请求超时（秒）
    PROXY_TIMEOUT: int = field(
        default_factory=lambda: int(os.getenv("PROXY_TIMEOUT", "30"))
    )
    # 最大重定向跟随次数
    MAX_REDIRECTS: int = field(
        default_factory=lambda: int(os.getenv("MAX_REDIRECTS", "10"))
    )
    # 爬取请求间隔（秒）
    SCRAPER_INTERVAL: float = field(
        default_factory=lambda: float(os.getenv("SCRAPER_INTERVAL", "0.5"))
    )
    # 会话闲置过期时间（分钟）
    SESSION_IDLE_MINUTES: int = field(
        default_factory=lambda: int(os.getenv("SESSION_IDLE_MINUTES", "30"))
    )
    # 缓存过期时间（秒）
    CACHE_TTL: int = field(
        default_factory=lambda: int(os.getenv("CACHE_TTL", "300"))
    )
    # Session 密钥（自动生成，也可通过环境变量覆盖）
    SESSION_SECRET: str = field(
        default_factory=lambda: os.getenv(
            "SESSION_SECRET",
            __import__("secrets").token_hex(32),
        )
    )
    # 开发模式
    DEBUG: bool = field(
        default_factory=lambda: os.getenv("DEBUG", "false").lower() == "true"
    )


settings = Settings()
