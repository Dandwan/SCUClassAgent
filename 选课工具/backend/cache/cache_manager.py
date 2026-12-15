"""
课程数据磁盘缓存管理器

将教务系统获取的课程数据持久化到本地文件系统。
每个选课模式（free/plan/depart/school）一个 JSON 文件。
TTL: 3 天，保存时自动清理过期页面缓存。

设计目标：后端缓存对前端透明。前端正常调用 GET /api/courses，
后端优先返回缓存数据，缓存不存在时再请求教务 API 并写入缓存。
"""

import json
import time
import logging
from pathlib import Path
from typing import Optional, List

from models.schemas import CourseInfo

logger = logging.getLogger(__name__)

# 缓存数据存放目录（与 backend/cache/ 同级）
CACHE_DIR = Path(__file__).resolve().parent / "data"
CACHE_TTL = 3 * 24 * 60 * 60  # 3 天（秒）
CACHE_VERSION = 1


class CourseCache:
    """文件系统课程缓存"""

    # ── 内部工具 ──────────────────────────────────────────

    @staticmethod
    def _ensure_dir():
        CACHE_DIR.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def _path(mode: str) -> Path:
        return CACHE_DIR / f"{mode}.json"

    # ── 读取 ──────────────────────────────────────────────

    @staticmethod
    def get(mode: str) -> Optional[List[CourseInfo]]:
        """
        读取指定模式的缓存课程数据。
        过期数据自动删除并返回 None。
        """
        CourseCache._ensure_dir()
        path = CourseCache._path(mode)
        if not path.exists():
            return None

        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)

            cached_at = data.get("cachedAt", 0)
            if time.time() - cached_at > CACHE_TTL:
                logger.info("Cache expired for mode=%s", mode)
                path.unlink(missing_ok=True)
                return None

            if data.get("version") != CACHE_VERSION:
                logger.info("Cache version mismatch for mode=%s, clearing", mode)
                path.unlink(missing_ok=True)
                return None

            raw = data.get("courses", [])
            courses = [CourseInfo.model_validate(c) for c in raw]
            logger.debug("Cache hit for mode=%s (%d courses)", mode, len(courses))
            return courses

        except Exception as e:
            logger.warning("Failed to read cache for mode=%s: %s", mode, e)
            # 损坏文件，删掉
            path.unlink(missing_ok=True)
            return None

    # ── 写入 ──────────────────────────────────────────────

    @staticmethod
    def set(mode: str, courses: List[CourseInfo]) -> None:
        """保存课程数据到缓存（覆盖写入）。"""
        CourseCache._ensure_dir()
        path = CourseCache._path(mode)
        try:
            data = {
                "version": CACHE_VERSION,
                "cachedAt": time.time(),
                "expiresAt": time.time() + CACHE_TTL,
                "count": len(courses),
                "courses": [c.model_dump() for c in courses],
            }
            with open(path, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, default=str)
            logger.info("Cached %d courses for mode=%s (%.1fMB)",
                        len(courses), mode, path.stat().st_size / 1024 / 1024)
        except Exception as e:
            logger.warning("Failed to write cache for mode=%s: %s", mode, e)

    # ── 删除 ──────────────────────────────────────────────

    @staticmethod
    def delete(mode: Optional[str] = None) -> int:
        """
        删除缓存。返回删除的文件数。
        mode=None → 清除所有缓存。
        mode=xxx → 只清除该模式。
        """
        CourseCache._ensure_dir()
        count = 0
        if mode:
            path = CourseCache._path(mode)
            if path.exists():
                path.unlink()
                count = 1
                logger.info("Cleared cache for mode=%s", mode)
        else:
            for p in CACHE_DIR.glob("*.json"):
                p.unlink()
                count += 1
            logger.info("Cleared all caches (%d files)", count)
        return count

    # ── 更新课余量 ────────────────────────────────────────

    @staticmethod
    def update_enrollments(updates: List[dict]) -> int:
        """
        遍历所有缓存文件，批量更新课程 enrolled 值。
        updates: [{course_code, seq_code, enrolled}, ...]
        返回实际更新的条目数。
        """
        CourseCache._ensure_dir()
        total_updated = 0

        for mode_file in CACHE_DIR.glob("*.json"):
            mode = mode_file.stem
            try:
                with open(mode_file, "r", encoding="utf-8") as f:
                    data = json.load(f)

                courses = data.get("courses", [])
                changed = False
                for upd in updates:
                    code = upd.get("course_code")
                    seq = upd.get("seq_code")
                    enrolled = upd.get("enrolled")
                    if enrolled is None:
                        continue
                    for course in courses:
                        if course.get("course_code") == code and course.get("seq_code") == seq:
                            old = course.get("enrolled", 0)
                            course["enrolled"] = enrolled
                            if old != enrolled:
                                changed = True
                                total_updated += 1
                            break

                if changed:
                    with open(mode_file, "w", encoding="utf-8") as f:
                        json.dump(data, f, ensure_ascii=False, default=str)
                    logger.debug("Updated enrollments in cache for mode=%s", mode)

            except Exception as e:
                logger.warning("Failed to update enrollments for mode=%s: %s", mode, e)

        return total_updated

    # ── 信息 ──────────────────────────────────────────────

    @staticmethod
    def info(mode: str) -> dict:
        """获取单个模式的缓存状态"""
        CourseCache._ensure_dir()
        path = CourseCache._path(mode)
        if not path.exists():
            return {"exists": False, "mode": mode}

        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            cached_at = data.get("cachedAt", 0)
            expires_at = data.get("expiresAt", 0)
            now = time.time()
            return {
                "exists": True,
                "mode": mode,
                "cachedAt": int(cached_at * 1000),
                "expiresAt": int(expires_at * 1000),
                "ttlRemaining": max(0, int((expires_at - now) * 1000)),
                "courseCount": data.get("count", 0),
                "expired": now - cached_at > CACHE_TTL,
                "fileSize": path.stat().st_size,
            }
        except Exception as e:
            logger.warning("Failed to read cache info for mode=%s: %s", mode, e)
            return {"exists": False, "mode": mode, "error": str(e)}

    @staticmethod
    def all_info() -> List[dict]:
        """获取所有模式的缓存状态"""
        CourseCache._ensure_dir()
        infos = []
        for p in sorted(CACHE_DIR.glob("*.json")):
            infos.append(CourseCache.info(p.stem))
        return infos
