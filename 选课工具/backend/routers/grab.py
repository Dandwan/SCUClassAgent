"""
抢课任务管理

提供后台选课的定时执行、频率控制和状态追踪。
复用 routers/courses.py 中的 _do_single_select 选课逻辑。

每门课程独立执行选课流程（含 tokenValue 获取、验证、提交），
仅在失败后按指定频率重试，成功后不再重试。
"""

import asyncio
import base64
import logging
import uuid
from datetime import datetime
from typing import Dict, List, Optional

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from config import settings
from models.schemas import (
    GrabCourseItem,
    GrabCourseStatusItem,
    StartGrabRequest,
    StopGrabRequest,
    GrabCaptchaSubmitRequest,
    AddGrabCoursesRequest,
)
from proxy.session import client_manager

logger = logging.getLogger(__name__)
router = APIRouter()


# ── 抢课任务管理器 ──────────────────────────────────────────


class GrabTask:
    """单个抢课任务的状态"""

    def __init__(
        self,
        task_id: str,
        session_id: str,
        courses: List[dict],
        start_time: str,
        max_frequency: float,
    ):
        self.task_id = task_id
        self.session_id = session_id
        self.status = "waiting"  # waiting / running / completed / stopped
        self.courses = [
            GrabCourseStatusItem(
                course_code=c["course_code"],
                seq_code=c["seq_code"],
            )
            for c in courses
        ]
        self.start_time = start_time
        self.max_frequency = max_frequency
        self.created_at = datetime.now().isoformat()
        self._loop_task: Optional[asyncio.Task] = None

        # ── 验证码相关 ──
        self._captcha_event: asyncio.Event = asyncio.Event()
        self._captcha_input: str = ""
        self.captcha_image: str = ""

    def to_dict(self) -> dict:
        result = {
            "task_id": self.task_id,
            "status": self.status,
            "total": len(self.courses),
            "success": sum(1 for c in self.courses if c.status == "success"),
            "failed": sum(1 for c in self.courses if c.status == "failed"),
            "blocked": sum(1 for c in self.courses if c.status == "blocked"),
            "pending": sum(1 for c in self.courses if c.status == "pending"),
            "courses": [c.model_dump() for c in self.courses],
            "start_time": self.start_time,
            "max_frequency": self.max_frequency,
            "created_at": self.created_at,
        }
        # 验证码状态时附带验证码图片（Base64 data URL）
        if self.status == "captcha" and self.captcha_image:
            result["captcha_image"] = f"data:image/png;base64,{self.captcha_image}"
        return result


class GrabTaskManager:
    """管理后台抢课任务的创建、运行和查询"""

    def __init__(self):
        self._tasks: Dict[str, GrabTask] = {}

    def create_task(
        self,
        session_id: str,
        courses: List[dict],
        start_time: str,
        max_frequency: float,
    ) -> GrabTask:
        task_id = str(uuid.uuid4())[:8]
        task = GrabTask(task_id, session_id, courses, start_time, max_frequency)
        self._tasks[task_id] = task
        return task

    def start_loop(self, task: GrabTask):
        """启动后台抢课循环（asyncio task）"""
        if task._loop_task and not task._loop_task.done():
            return
        task._loop_task = asyncio.create_task(self._run_grab_loop(task))

    async def _run_grab_loop(self, task: GrabTask):
        """后台抢课主循环"""
        session_id = task.session_id
        courses = task.courses
        max_frequency = task.max_frequency
        min_interval = 1.0 / max_frequency if max_frequency > 0 else 1.0

        # ── 等待开始时间 ──
        if task.start_time.lower() != "now":
            try:
                start_dt = datetime.fromisoformat(task.start_time)
                now = datetime.now()
                wait_seconds = (start_dt - now).total_seconds()
                if wait_seconds > 0:
                    logger.info(
                        "Grab %s: waiting %.0fs until %s",
                        task.task_id, wait_seconds, task.start_time,
                    )
                    task.status = "waiting"
                    await asyncio.sleep(wait_seconds)
            except Exception as e:
                logger.warning("Grab %s: invalid start_time '%s': %s", task.task_id, task.start_time, e)

        # 检查是否在等待期间被停止
        if task.status == "stopped":
            return

        task.status = "running"
        logger.info(
            "Grab %s: started (%d courses, %.2f Hz)",
            task.task_id, len(courses), max_frequency,
        )

        # ── 获取 httpx 客户端 ──
        client = await client_manager.get_or_create(session_id)

        # ── 预导入选课函数（避免循环内重复导入） ──
        from routers.courses import _do_single_select, _fetch_fajhh

        # ── 获取 fajhh（方案计划号，带重试） ──
        # 教务系统可能暂时不可达，持续重试直到成功或被停止
        fajhh = ""
        while task.status != "stopped" and not fajhh:
            fajhh = await _fetch_fajhh(client)
            if not fajhh:
                logger.warning(
                    "Grab %s: failed to fetch fajhh, retrying in 5s",
                    task.task_id,
                )
                await asyncio.sleep(5)

        if task.status == "stopped":
            return

        # ── 主循环（与批量选课复用同一套 _do_single_select 流程） ──
        while task.status != "stopped":
            # 收集未成功的课程（pending 或 failed）
            to_retry = [c for c in courses if c.status in ("pending", "failed")]

            # 没有可重试的课程 → 检查是否全部终态
            if not to_retry:
                # 全部 success/blocked → 完成
                if all(c.status in ("success", "blocked") for c in courses):
                    task.status = "completed"
                break

            # 逐个处理（同批量选课：每门课程独立获取 tokenValue + 提交）
            for course in to_retry:
                if task.status == "stopped":
                    break

                result = await _do_single_select(
                    client,
                    course.course_code,
                    course.seq_code,
                    fajhh,
                    input_code="",
                    deal_type="5",
                )

                course.attempts += 1

                if result.success:
                    course.status = "success"
                    course.message = "选课成功"
                    logger.info(
                        "Grab %s: %s_%s ✅ 成功（第 %d 次）",
                        task.task_id, course.course_code, course.seq_code,
                        course.attempts,
                    )
                    # 成功后不等待，继续处理下一个
                    continue

                elif result.need_captcha:
                    course.status = "blocked"
                    course.message = "需要验证码"
                    logger.info(
                        "Grab %s: %s_%s 🔒 需要验证码，等待用户输入",
                        task.task_id, course.course_code, course.seq_code,
                    )

                    # ── 验证码处理循环 ──
                    while task.status not in ("stopped",):
                        # 1) 刷新验证码图片
                        try:
                            cap_resp = await client.get(
                                f"{settings.JW_BASE_URL}/student/courseSelect/selectCourse/getYzmPic",
                                headers={
                                    "Referer": (
                                        f"{settings.JW_BASE_URL}/student/courseSelect/selectCourse/index"
                                    ),
                                },
                                timeout=15,
                            )
                            task.captcha_image = base64.b64encode(cap_resp.content).decode("utf-8")
                        except Exception as e:
                            logger.warning("Grab %s: 获取验证码图片失败: %s", task.task_id, e)
                            task.captcha_image = ""

                        # 2) 通知前端需要验证码
                        task.status = "captcha"
                        task._captcha_event.clear()

                        # 3) 等待用户输入验证码
                        await task._captcha_event.wait()

                        # 中途被停止
                        if task.status == "stopped":
                            break

                        # 4) 用验证码重试选课
                        retry_result = await _do_single_select(
                            client,
                            course.course_code,
                            course.seq_code,
                            fajhh,
                            input_code=task._captcha_input,
                            deal_type="5",
                        )
                        course.attempts += 1

                        if retry_result.success:
                            course.status = "success"
                            course.message = "选课成功"
                            task.captcha_image = ""
                            logger.info(
                                "Grab %s: %s_%s ✅ 验证码通过（第 %d 次）",
                                task.task_id, course.course_code, course.seq_code,
                                course.attempts,
                            )
                            break
                        elif retry_result.need_captcha:
                            course.status = "blocked"
                            course.message = "验证码错误，请重试"
                            logger.info(
                                "Grab %s: %s_%s 🔒 验证码错误，重试",
                                task.task_id, course.course_code, course.seq_code,
                            )
                            continue
                        else:
                            course.status = "failed"
                            course.message = (retry_result.message or "选课失败")[:100]
                            task.captcha_image = ""
                            logger.info(
                                "Grab %s: %s_%s ❌ 验证码后失败: %s",
                                task.task_id, course.course_code, course.seq_code,
                                retry_result.message[:60],
                            )
                            break

                    # 恢复 running（若未被停止）
                    if task.status == "captcha":
                        task.status = "running"
                    continue

                else:
                    course.status = "failed"
                    course.message = (result.message or "选课失败")[:100]
                    logger.debug(
                        "Grab %s: %s_%s ❌ %s",
                        task.task_id, course.course_code, course.seq_code,
                        result.message[:60],
                    )

                # ★ 仅在失败后等待频率间隔
                await asyncio.sleep(min_interval)

            # 给其他协程让出控制权
            await asyncio.sleep(0.01)

        logger.info("Grab %s: finished (status=%s)", task.task_id, task.status)

    def stop_task(self, task_id: str) -> bool:
        """停止抢课任务"""
        task = self._tasks.get(task_id)
        if not task:
            return False
        task.status = "stopped"
        # 如果正卡在验证码等待上，触发 event 让循环退出
        if not task._captcha_event.is_set():
            task._captcha_event.set()
        return True

    def get_status(self, task_id: str) -> Optional[dict]:
        """获取抢课任务状态"""
        task = self._tasks.get(task_id)
        if not task:
            return None
        return task.to_dict()


# 全局单例
grab_manager = GrabTaskManager()


# ── API 端点 ──────────────────────────────────────────────


@router.post("/courses/grab/start")
async def start_grab(request: Request, body: StartGrabRequest):
    """
    开始抢课任务。

    将指定课程列表提交到后台抢课任务管理器。
    任务按指定时间启动，按指定频率重试失败的课程。
    复用现有的选课逻辑（含 tokenValue 获取、验证码验证等）。

    Request body:
        courses: 课程列表
        start_time: 开始时间（ISO 格式或 "now"）
        max_frequency: 最大频率（次/秒，0.1~10）
    """
    session_id = request.session.get("sid")
    if not session_id:
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    if not body.courses:
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": "请至少选择一门课程"},
        )

    task = grab_manager.create_task(
        session_id,
        [c.model_dump() for c in body.courses],
        body.start_time,
        body.max_frequency,
    )
    grab_manager.start_loop(task)

    logger.info(
        "Grab started: task=%s, courses=%d, start=%s, freq=%.2fHz",
        task.task_id, len(body.courses), body.start_time, body.max_frequency,
    )

    return {
        "success": True,
        "data": {
            "task_id": task.task_id,
            "status": task.status,
            "total": len(task.courses),
        },
    }


@router.get("/courses/grab/status")
async def get_grab_status(request: Request, task_id: str):
    """
    获取抢课任务状态。

    返回每门课程的状态（pending/success/failed/blocked）、
    尝试次数、以及任务的总体状态。

    Query params:
        task_id: 抢课任务 ID
    """
    session_id = request.session.get("sid")
    if not session_id:
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    status = grab_manager.get_status(task_id)
    if not status:
        return JSONResponse(
            status_code=404,
            content={"success": False, "error": "抢课任务不存在"},
        )

    return {"success": True, "data": status}


@router.post("/courses/grab/stop")
async def stop_grab(request: Request, body: StopGrabRequest):
    """
    停止抢课任务。

    立即停止指定任务的抢课循环。
    已成功的课程不受影响，未完成的课程标记为停止状态。

    Request body:
        task_id: 要停止的抢课任务 ID
    """
    session_id = request.session.get("sid")
    if not session_id:
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    ok = grab_manager.stop_task(body.task_id)
    if not ok:
        return JSONResponse(
            status_code=404,
            content={"success": False, "error": "抢课任务不存在"},
        )

    logger.info("Grab stopped: task=%s", body.task_id)
    return {
        "success": True,
        "data": {"task_id": body.task_id, "status": "stopped"},
    }


@router.post("/courses/grab/captcha")
async def submit_grab_captcha(request: Request, body: GrabCaptchaSubmitRequest):
    """
    提交抢课验证码。

    用户看到验证码图片后输入验证码，通过此接口提交。
    验证码会传递给后台正在阻塞等待的抢课循环，
    循环收到后会用该验证码重试失败课程。

    Request body:
        task_id: 抢课任务 ID
        input_code: 验证码
    """
    session_id = request.session.get("sid")
    if not session_id:
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    task = grab_manager._tasks.get(body.task_id)
    if not task:
        return JSONResponse(
            status_code=404,
            content={"success": False, "error": "抢课任务不存在"},
        )

    if task.status != "captcha":
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": f"抢课任务当前状态不是 captcha（{task.status}）"},
        )

    task._captcha_input = body.input_code
    task._captcha_event.set()

    logger.info("Grab %s: captcha submitted (code=%s)", body.task_id, body.input_code)
    return {
        "success": True,
        "data": {"task_id": body.task_id, "input_code": body.input_code},
    }


@router.get("/courses/grab/list")
async def list_grab_tasks(request: Request):
    """
    获取当前登录用户的所有抢课任务列表。

    返回所有活跃（waiting/running/captcha）和已结束（completed/stopped）的任务状态。
    """
    session_id = request.session.get("sid")
    if not session_id:
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    tasks = [
        task.to_dict()
        for task in grab_manager._tasks.values()
        if task.session_id == session_id
    ]
    # 最新的在前
    tasks.sort(key=lambda t: t.get("created_at", ""), reverse=True)

    return {"success": True, "data": {"tasks": tasks}}


@router.post("/courses/grab/add")
async def add_grab_courses(request: Request, body: AddGrabCoursesRequest):
    """
    追加课程到现有抢课任务。

    将新课程加入指定任务的课程列表（状态 initial），
    如果任务已结束（completed/stopped）则重新启动。

    Request body:
        task_id: 抢课任务 ID
        courses: 要追加的课程列表
    """
    session_id = request.session.get("sid")
    if not session_id:
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    task = grab_manager._tasks.get(body.task_id)
    if not task:
        return JSONResponse(
            status_code=404,
            content={"success": False, "error": "抢课任务不存在"},
        )

    # 去重：已有课程不重复添加
    existing = {(c.course_code, c.seq_code) for c in task.courses}
    added = 0
    for c in body.courses:
        key = (c.course_code, c.seq_code)
        if key not in existing:
            task.courses.append(GrabCourseStatusItem(
                course_code=c.course_code,
                seq_code=c.seq_code,
                status="pending",
            ))
            existing.add(key)
            added += 1

    # 如果任务已结束，重新启动
    if task.status in ("completed", "stopped") and added > 0:
        task.status = "waiting"
        task.start_time = "now"
        grab_manager.start_loop(task)
        logger.info(
            "Grab %s: restarted with %d new courses (total %d)",
            body.task_id, added, len(task.courses),
        )
    else:
        logger.info(
            "Grab %s: added %d courses (total %d, dedup=%d)",
            body.task_id, added, len(task.courses), len(body.courses) - added,
        )

    return {
        "success": True,
        "data": {
            "task_id": task.task_id,
            "status": task.status,
            "total": len(task.courses),
            "added": added,
        },
    }
