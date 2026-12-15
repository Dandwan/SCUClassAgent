"""
配置模块 — 集中管理所有配置项

使用 pydantic-settings 从环境变量读取配置，提供合理默认值。
严禁硬编码配置值散布到其他文件中。
"""

from dataclasses import dataclass, field
import json
import os
from pathlib import Path


def _json_env(name: str, default):
    """读取 JSON 格式的环境变量；缺失或非法时回退默认值。"""
    raw = os.getenv(name)
    if not raw:
        return default
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return default


def _ai_config_dir() -> str:
    """AI 配置目录：默认放在项目外的用户配置目录。"""
    return os.getenv("AI_CONFIG_DIR", str(Path.home() / ".config" / "scu-course-tool"))


# 12 节默认作息（仅在用户未自定义时使用；可在页面或环境变量中覆盖）
_DEFAULT_PERIOD_TIMES = [
    {"period": 1, "start": "08:00", "end": "08:45"},
    {"period": 2, "start": "08:55", "end": "09:40"},
    {"period": 3, "start": "10:00", "end": "10:45"},
    {"period": 4, "start": "10:55", "end": "11:40"},
    {"period": 5, "start": "14:00", "end": "14:45"},
    {"period": 6, "start": "14:55", "end": "15:40"},
    {"period": 7, "start": "16:00", "end": "16:45"},
    {"period": 8, "start": "16:55", "end": "17:40"},
    {"period": 9, "start": "19:00", "end": "19:45"},
    {"period": 10, "start": "19:55", "end": "20:40"},
    {"period": 11, "start": "20:50", "end": "21:35"},
    {"period": 12, "start": "21:45", "end": "22:30"},
]

_DEFAULT_STRESS_WEIGHTS = {
    "per_period": 1.0,
    "early_penalty": 1.0,
    "late_penalty": 1.0,
    "consecutive_penalty": 0.5,
    "campus_transfer_penalty": 2.0,
}

# AI Agent 默认系统提示词（可在环境变量 AI_SYSTEM_PROMPT 中整体覆盖）。
# 仅描述模拟课表操作边界；真实选课由工具白名单在代码层禁止，不依赖提示词。
_DEFAULT_AI_SYSTEM_PROMPT = (
    "你是四川大学选课辅助助手。你只能操作本地的模拟课表，"
    "绝不能执行真实选课、退课或抢课。"
    "需要课程、计划、指标或优化信息时，优先调用提供的工具，不要臆测。"
    "信息不足或需要在多个方案之间取舍时，先调用 ask_user 向用户提问。"
    "所有计划修改都可以通过版本历史回滚；回答简洁、准确，使用中文。"
)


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

    # ── 模拟课表（计划）配置 ──────────────────────────────────
    # 计划持久化目录：项目外的运行数据目录，可按环境变量覆盖。
    plan_store_dir: str = field(
        default_factory=lambda: os.getenv(
            "PLAN_STORE_DIR",
            str(Path.home() / ".cache" / "scu-course-tool" / "plans"),
        )
    )
    # 蒙特卡洛分析迭代次数（有界，默认 1000）
    plan_analysis_iterations: int = field(
        default_factory=lambda: int(os.getenv("PLAN_ANALYSIS_ITERATIONS", "1000"))
    )
    # 12 节默认作息（JSON 环境变量可整体覆盖）
    default_period_times: list = field(
        default_factory=lambda: _json_env(
            "DEFAULT_PERIOD_TIMES", _DEFAULT_PERIOD_TIMES
        )
    )
    # 每日睡眠+洗漱总时长（分钟）
    default_sleep_wash_minutes: int = field(
        default_factory=lambda: int(os.getenv("DEFAULT_SLEEP_WASH_MINUTES", "540"))
    )
    # 午觉充足的午休阈值（分钟）
    default_nap_sufficient_minutes: int = field(
        default_factory=lambda: int(os.getenv("DEFAULT_NAP_SUFFICIENT_MINUTES", "60"))
    )
    # 压力公式默认权重（JSON 环境变量可整体覆盖）
    default_stress_weights: dict = field(
        default_factory=lambda: _json_env(
            "DEFAULT_STRESS_WEIGHTS", _DEFAULT_STRESS_WEIGHTS
        )
    )
    # 无法从数据推导周次时使用的总周数
    default_total_weeks: int = field(
        default_factory=lambda: int(os.getenv("DEFAULT_TOTAL_WEEKS", "16"))
    )

    # ── AI 上游设置（任务 006 s3）─────────────────────────────
    # AI 配置目录（项目外），默认 ~/.config/scu-course-tool/。
    ai_config_dir: str = field(default_factory=_ai_config_dir)
    # 本机主密钥文件路径（Fernet key，文件 0600、目录 0700）。
    ai_master_key_path: str = field(
        default_factory=lambda: os.getenv(
            "AI_MASTER_KEY_PATH",
            str(Path(_ai_config_dir()) / "ai_master.key"),
        )
    )
    # 多上游配置文件路径（JSON，项目外，按 client_id 哈希隔离）。
    ai_providers_file: str = field(
        default_factory=lambda: os.getenv(
            "AI_PROVIDERS_FILE",
            str(Path(_ai_config_dir()) / "ai_providers.json"),
        )
    )
    # 每个计划保留的版本上限（任务 006 s2 的版本历史）。
    plan_version_limit: int = field(
        default_factory=lambda: int(os.getenv("PLAN_VERSION_LIMIT", "50"))
    )
    # Agent 工具调用最大轮次。
    ai_agent_max_rounds: int = field(
        default_factory=lambda: int(os.getenv("AI_AGENT_MAX_ROUNDS", "12"))
    )
    # 对话历史保留条数上限。
    ai_conversation_history_limit: int = field(
        default_factory=lambda: int(os.getenv("AI_CONVERSATION_HISTORY_LIMIT", "40"))
    )
    # 默认系统提示词（可整体覆盖）。
    ai_system_prompt: str = field(
        default_factory=lambda: os.getenv(
            "AI_SYSTEM_PROMPT", _DEFAULT_AI_SYSTEM_PROMPT
        )
    )


settings = Settings()
