"""
教务会话管理模块

管理教务系统的 Cookie 存储和会话关联。
每个浏览器 session 对应一个服务端教务会话。
Cookie 同时存内存和本地磁盘（pickle 序列化），30 分钟闲置自动清理。
使用 asyncio.Lock 保护字典的并发写入。
"""

import time
import pickle
import logging
from pathlib import Path
from typing import Optional

import httpx
import asyncio

from config import settings

logger = logging.getLogger(__name__)

# Cookie 持久化目录
_COOKIE_DIR = Path.home() / ".cache" / "scu-course-tool" / "sessions"


class JWClientManager:
    """教务系统 HTTP 客户端管理器"""

    def __init__(self):
        # key: session_id, value: {client, last_access, logged_in}
        self._sessions: dict[str, dict] = {}
        self._lock = asyncio.Lock()
        # 启动时 cookie 预验证状态
        self._startup_validated: bool = False
        self._startup_cookie_path: Optional[Path] = None
        _COOKIE_DIR.mkdir(parents=True, exist_ok=True)

    def _cookie_path(self, session_id: str) -> Path:
        """获取 session 对应的 cookie 文件路径"""
        # session_id 可能包含不安全字符，取 hex 摘要做文件名
        import hashlib
        safe = hashlib.sha256(session_id.encode()).hexdigest()[:32]
        return _COOKIE_DIR / f"{safe}.pkl"

    def _save_cookies_to_disk(self, session_id: str, client: httpx.AsyncClient):
        """将 httpx 客户端的 CookieJar 序列化到磁盘"""
        try:
            jar_cookies = list(client.cookies.jar)
            if not jar_cookies:
                return
            data = []
            for c in jar_cookies:
                data.append({
                    "name": c.name,
                    "value": c.value,
                    "domain": c.domain,
                    "path": c.path,
                    "expires": c.expires,
                    "secure": c.secure,
                    "httponly": getattr(c, "httponly", False),  # type: ignore[attr-defined]
                })
            path = self._cookie_path(session_id)
            with open(path, "wb") as f:
                pickle.dump(data, f)
            logger.debug("Saved %d cookies to %s", len(data), path)
        except Exception as e:
            logger.warning("Failed to save cookies to disk: %s", e)

    def _load_cookies_from_disk(self, session_id: str, client: httpx.AsyncClient):
        """从磁盘恢复 CookieJar"""
        path = self._cookie_path(session_id)
        if not path.exists():
            return
        try:
            with open(path, "rb") as f:
                data = pickle.load(f)
            from http.cookies import SimpleCookie
            for entry in data:
                # 构造 SimpleCookie 再设置到 jar
                c = SimpleCookie()
                c[entry["name"]] = entry["value"]
                morsel = c[entry["name"]]
                if entry.get("domain"):
                    morsel["domain"] = entry["domain"]
                if entry.get("path"):
                    morsel["path"] = entry["path"]
                if entry.get("expires"):
                    morsel["expires"] = entry["expires"]
                if entry.get("secure"):
                    morsel["secure"] = True
                # 通过 httpx Cookies 对象设置
                client.cookies.set(
                    entry["name"],
                    entry["value"],
                    domain=entry.get("domain") or "",
                    path=entry.get("path") or "/",
                )
            logger.info("Loaded %d cookies from %s", len(data), path)
        except Exception as e:
            logger.warning("Failed to load cookies from disk: %s", e)
            # 损坏的 cookie 文件直接删除
            try:
                path.unlink()
            except Exception:
                pass

    def _delete_cookie_file(self, session_id: str):
        """删除磁盘上的 cookie 文件"""
        try:
            path = self._cookie_path(session_id)
            if path.exists():
                path.unlink()
        except Exception:
            pass

    def _has_valid_cookies(self, client: httpx.AsyncClient) -> bool:
        """检查客户端是否持有有效的教务会话 cookie"""
        try:
            jar_cookies = list(client.cookies.jar)
            cookie_names = {c.name for c in jar_cookies}
            # 检查是否存在教务认证 cookie
            return bool(
                "JSESSIONID" in cookie_names
                or "student.urpSoft.cn" in cookie_names
            )
        except Exception:
            return False

    # ── 启动时 Cookie 验证 ────────────────────────────────────

    @staticmethod
    def _find_latest_cookie_file() -> Optional[Path]:
        """扫描 cookie 目录，返回最新修改的 .pkl 文件"""
        if not _COOKIE_DIR.exists():
            return None
        files = list(_COOKIE_DIR.glob("*.pkl"))
        return max(files, key=lambda p: p.stat().st_mtime) if files else None

    def _load_cookies_from_path(self, path: Path, client: httpx.AsyncClient) -> bool:
        """从指定路径加载 cookie 到客户端"""
        try:
            with open(path, "rb") as f:
                data = pickle.load(f)
            for entry in data:
                client.cookies.set(
                    entry["name"], entry["value"],
                    domain=entry.get("domain") or "",
                    path=entry.get("path") or "/",
                )
            logger.info("Loaded %d cookies from %s", len(data), path)
            return True
        except Exception as e:
            logger.warning("Failed to load cookies from %s: %s", path, e)
            return False

    @staticmethod
    async def _validate_cookie_remotely(client: httpx.AsyncClient) -> bool:
        """通过真实教务请求验证 Cookie 是否仍然有效"""
        try:
            # 请求课表 JSON API —— 需要登录才能访问，轻量级
            resp = await client.get(
                f"{settings.JW_BASE_URL}/student/courseSelect/thisSemesterCurriculum/callback",
                params={"planCode": settings.PLAN_CODE, "semesterId": ""},
                follow_redirects=False,
                timeout=10.0,
            )
            # 200 → cookie 有效；重定向(302/301) → cookie 已过期
            return resp.status_code == 200
        except Exception:
            return False

    async def validate_on_startup(self) -> bool:
        """启动时：加载最新 cookie 并远程验证是否可用"""
        async with self._lock:
            latest = self._find_latest_cookie_file()
            if not latest:
                logger.info("Startup: no saved cookie found, login required")
                self._startup_validated = False
                return False

            # 创建临时客户端加载 cookie
            temp_client = httpx.AsyncClient(
                base_url=settings.JW_BASE_URL,
                timeout=settings.PROXY_TIMEOUT,
                follow_redirects=False,
                verify=False,
            )
            loaded = self._load_cookies_from_path(latest, temp_client)

            if loaded:
                valid = await self._validate_cookie_remotely(temp_client)
                await temp_client.aclose()

                if valid:
                    self._startup_validated = True
                    self._startup_cookie_path = latest
                    logger.info("Startup: saved cookie is VALID, pre-authenticated")
                    return True

                logger.info("Startup: saved cookie is EXPIRED, login required")
            else:
                await temp_client.aclose()

            self._startup_validated = False
            return False

    async def delete_all_cookies(self):
        """登录前清理：删除所有旧 cookie 文件"""
        async with self._lock:
            count = 0
            for path in _COOKIE_DIR.glob("*.pkl"):
                try:
                    path.unlink()
                    count += 1
                except Exception:
                    pass
            if count:
                logger.info("Deleted %d old cookie files before login", count)

    async def get_or_create(self, session_id: str) -> httpx.AsyncClient:
        """获取或创建带 Cookie 的 httpx 客户端"""
        async with self._lock:
            now = time.time()
            entry = self._sessions.get(session_id)

            if entry is not None:
                entry["last_access"] = now
                # 后端重启后 logged_in 可能为 False，但磁盘 cookie 仍有效
                if not entry["logged_in"] and self._has_valid_cookies(entry["client"]):
                    entry["logged_in"] = True
                    logger.info("Re-validated logged-in session from cookies: %s", session_id[:16])
                return entry["client"]

            # 清理过期会话
            self._cleanup_locked(now)

            # 创建新会话
            client = httpx.AsyncClient(
                base_url=settings.JW_BASE_URL,
                timeout=settings.PROXY_TIMEOUT,
                follow_redirects=False,  # 手动控制重定向以捕获 Cookie
                verify=False,  # 教务系统通常使用自签名证书
            )

            # 先尝试加载 session 专属的 cookie 文件
            self._load_cookies_from_disk(session_id, client)
            has_cookies = self._has_valid_cookies(client)

            # 如果 session 专属 cookie 不存在，尝试加载共享 cookie
            if not has_cookies and self._startup_validated:
                # 共享 cookie 可能被后续登录轮换（旧文件已被删除），
                # 此时回退到磁盘上最新的 cookie 文件，避免新会话掉登录态。
                path = self._startup_cookie_path
                if path is None or not path.exists():
                    latest = self._find_latest_cookie_file()
                    if latest is not None:
                        path = latest
                        self._startup_cookie_path = latest
                        logger.info("Shared cookie rotated, now using: %s", latest.name)
                if path is not None and path.exists():
                    self._load_cookies_from_path(path, client)
                    has_cookies = self._has_valid_cookies(client)
                    if has_cookies:
                        logger.info(
                            "Loaded shared startup cookie for session: %s",
                            session_id[:16],
                        )

            # 判定登录状态：启动时已验证 + 有 cookie → 标记已登录
            logged_in = self._startup_validated and has_cookies

            self._sessions[session_id] = {
                "client": client,
                "logged_in": logged_in,
                "last_access": now,
            }
            if logged_in:
                logger.info("Restored logged-in session from disk cookies: %s", session_id[:16])
            return client

    async def save_cookies(self, session_id: str, response: httpx.Response):
        """从 httpx 响应中提取并保存 Set-Cookie（内存 + 磁盘）"""
        async with self._lock:
            entry = self._sessions.get(session_id)
            if entry is None:
                return

            client = entry["client"]
            # httpx.AsyncClient 自动管理 CookieJar
            # 只需要确保响应被处理即可
            for cookie in response.cookies.jar:
                client.cookies.jar.set_cookie(cookie)
                logger.debug("Saved cookie: %s", cookie.name)

            # 持久化到磁盘
            self._save_cookies_to_disk(session_id, client)

    async def set_logged_in(self, session_id: str, logged_in: bool = True):
        """标记会话登录状态"""
        async with self._lock:
            entry = self._sessions.get(session_id)
            if entry:
                entry["logged_in"] = logged_in

    async def is_logged_in(self, session_id: str) -> bool:
        """判断是否有有效教务会话"""
        async with self._lock:
            entry = self._sessions.get(session_id)
            return entry["logged_in"] if entry else False

    async def get_client(self, session_id: str) -> Optional[httpx.AsyncClient]:
        """获取已存在的客户端（不创建新会话）"""
        async with self._lock:
            entry = self._sessions.get(session_id)
            if entry is None:
                return None
            entry["last_access"] = time.time()
            return entry["client"]

    async def destroy(self, session_id: str):
        """销毁会话"""
        async with self._lock:
            entry = self._sessions.pop(session_id, None)
            if entry:
                await entry["client"].aclose()
                self._delete_cookie_file(session_id)

    def _cleanup_locked(self, now: float):
        """清理闲置超时会话（调用者必须持有锁）"""
        idle_threshold = now - settings.SESSION_IDLE_MINUTES * 60
        expired = [
            sid
            for sid, entry in self._sessions.items()
            if entry["last_access"] < idle_threshold
        ]
        for sid in expired:
            logger.info("Cleaning up idle session: %s", sid)
            entry = self._sessions.pop(sid, None)
            if entry:
                # 异步 close 无法在同步上下文中 await，交给调用方处理
                import asyncio as _asyncio
                try:
                    _asyncio.ensure_future(entry["client"].aclose())
                except RuntimeError:
                    pass
                self._delete_cookie_file(sid)

    async def cleanup_expired(self):
        """异步清理过期会话（含磁盘文件）"""
        async with self._lock:
            now = time.time()
            idle_threshold = now - settings.SESSION_IDLE_MINUTES * 60
            expired = [
                (sid, entry)
                for sid, entry in list(self._sessions.items())
                if entry["last_access"] < idle_threshold
            ]
            for sid, entry in expired:
                logger.info("Cleaning up expired session: %s", sid)
                await entry["client"].aclose()
                del self._sessions[sid]
                self._delete_cookie_file(sid)


# 全局单例
client_manager = JWClientManager()


# ── 便捷函数 ─────────────────────────────────────────────────


async def get_jw_session(session_id: str) -> httpx.AsyncClient:
    """获取或创建带 Cookie 的 httpx 客户端"""
    return await client_manager.get_or_create(session_id)


async def save_cookies(session_id: str, response: httpx.Response):
    """保存登录后的 Cookie（内存 + 磁盘）"""
    await client_manager.save_cookies(session_id, response)


async def is_logged_in(session_id: str) -> bool:
    """判断是否有有效教务会话"""
    return await client_manager.is_logged_in(session_id)


async def set_logged_in(session_id: str, logged_in: bool = True):
    """设置登录状态"""
    await client_manager.set_logged_in(session_id, logged_in)


async def get_client(session_id: str):
    """获取现有客户端"""
    return await client_manager.get_client(session_id)


async def delete_all_cookies():
    """删除所有 cookie 文件（登录前清理）"""
    await client_manager.delete_all_cookies()


async def validate_on_startup():
    """启动时验证最新 cookie（可供 lifespan 调用）"""
    return await client_manager.validate_on_startup()
