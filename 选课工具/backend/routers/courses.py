"""
课程 API 路由

- GET /api/courses — 返回可选课程列表（分页），支持筛选
- GET /api/courses/filters — 返回筛选选项（院系/类别等）
- POST /api/courses/select — 选课提交（自动获取 tokenValue）
- GET /api/courses/select/captcha — 获取验证码图片（Base64）
- GET /api/courses/{course_code} — 返回单门课程详情
"""

import logging
import re
from typing import Optional

from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse

from config import settings
from proxy.session import is_logged_in, client_manager
from scraper.courses import fetch_available_courses
from models.schemas import (
    SelectCourseRequest,
    CourseIdentifier,
    RefreshEnrollmentRequest,
    EnrollmentUpdate,
    BatchSelectCourseRequest,
    BatchSelectItem,
    SingleSelectResult,
)

logger = logging.getLogger(__name__)
router = APIRouter()


# ── 辅助函数：自动获取 tokenValue 和 fajhh ────────────────────────


async def _fetch_token_value(client) -> str:
    """
    从教务选课主页面获取 tokenValue。

    访问 /student/courseSelect/selectCourse/index，
    解析 <input id="tokenValue"> 的 value。
    """
    try:
        resp = await client.get(
            f"{settings.JW_BASE_URL}/student/courseSelect/selectCourse/index"
        )
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(resp.text, "html.parser")
        tv = soup.find(id="tokenValue")
        if tv and tv.get("value"):
            return str(tv["value"])
        logger.warning("tokenValue not found on selection page")
    except Exception as e:
        logger.warning("Failed to fetch tokenValue: %s", e)
    return ""


async def _fetch_fajhh(client) -> str:
    """
    从自由选课页面获取 fajhh（方案计划号）。

    访问 /student/courseSelect/freeCourse/index，
    解析 <input name="fajhh"> 的 value。
    """
    try:
        resp = await client.get(
            f"{settings.JW_BASE_URL}/student/courseSelect/freeCourse/index"
        )
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(resp.text, "html.parser")
        fajhh_input = soup.find("input", {"name": "fajhh"})
        if fajhh_input and fajhh_input.get("value"):
            return str(fajhh_input["value"])
        # 调试：输出页面关键特征
        title = soup.find("title")
        has_login_form = bool(soup.find("input", {"name": "username"}))
        has_fajhh_input = bool(soup.find("input", {"name": "fajhh"}))
        logger.warning(
            "fajhh not found. title=%s, has_login_form=%s, has_fajhh_input=%s, url=%s",
            title.text[:60] if title else "N/A",
            has_login_form, has_fajhh_input,
            resp.url,
        )
    except Exception as e:
        logger.warning("Failed to fetch fajhh: %s", e)
    return ""


async def _extract_selection_result(html: str, client) -> dict:
    """
    在 checkInputCodeAndSubmit 验证通过后，waitingfor 返回"处理中"页面。
    实际选课结果需要轮询 /student/courseSelect/selectResult/query 获取。

    Returns:
        dict with keys:
        - message: 选课结果消息（如"选课成功"或错误描述）
        - success: bool
    """
    import asyncio
    from bs4 import BeautifulSoup

    # 从 HTML 中提取 redisKey
    soup = BeautifulSoup(html, "html.parser")
    redis_key = ""
    for script in soup.find_all("script"):
        if script.string:
            match = re.search(r'var\s+redisKey\s*=\s*"([^"]+)"', script.string)
            if match:
                redis_key = match.group(1)
                break

    if not redis_key:
        # 兜底：从页面文本中搜索错误信息
        body = soup.get_text(separator="\n", strip=True)
        return {
            "message": body[:300],
            "success": False,
            "detail": body[:500],
        }

    # 轮询结果接口（最多 15 次，每次 1 秒）
    for i in range(15):
        await asyncio.sleep(1)
        try:
            query_resp = await client.post(
                f"{settings.JW_BASE_URL}/student/courseSelect/selectResult/query",
                data={"kcNum": "1", "redisKey": redis_key},
                headers={
                    "Content-Type": "application/x-www-form-urlencoded",
                    "X-Requested-With": "XMLHttpRequest",
                },
            )
            data = query_resp.json()
            results = data.get("result", [])
            if not results:
                continue

            # result 数组: ["", "courseCode_seq:消息"]
            for entry in results:
                if ":" in str(entry):
                    _, msg = str(entry).split(":", 1)
                    if msg:
                        is_success = "选课成功" in msg and "冲突" not in msg and "失败" not in msg
                        return {
                            "message": msg.strip(),
                            "success": is_success,
                            "detail": msg.strip(),
                        }

            if data.get("isFinish"):
                break
        except Exception as e:
            logger.debug("selectResult/query poll #%d: %s", i + 1, e)
            continue

    # 轮询超时，返回"处理中"
    return {
        "message": "选课已提交，系统正在处理中",
        "success": False,
        "detail": "轮询超时",
    }


async def _do_single_select(
    client,
    course_code: str,
    seq_code: str,
    fajhh: str,
    input_code: str = "",
    deal_type: str = "5",
) -> SingleSelectResult:
    """
    执行单门课程的完整选课流程。

    步骤：获取 tokenValue → checkInputCodeAndSubmit → waitingfor → 解析结果。
    每门课程独立获取 tokenValue，避免 token 复用冲突。
    """
    from urllib.parse import urlencode

    try:
        # 1) 获取 tokenValue
        token_value = await _fetch_token_value(client)
        if not token_value:
            return SingleSelectResult(
                course_code=course_code,
                seq_code=seq_code,
                success=False,
                message="无法获取 tokenValue，请确保已登录",
            )

        # 2) 构造表单数据
        form_data = {
            "dealType": deal_type,
            "kcIds": f"{course_code}_{seq_code}",
            "kcms": "",
            "fajhh": fajhh,
            "fj": "",
            "sj": "0_0",
        }
        params_str = urlencode(form_data)

        # 3) checkInputCodeAndSubmit — 验证
        check_url = (
            f"{settings.JW_BASE_URL}/student/courseSelect/selectCourse/"
            "checkInputCodeAndSubmit"
        )
        check_data = f"{params_str}&inputCode={input_code}&tokenValue={token_value}"

        check_headers = {
            "Content-Type": "application/x-www-form-urlencoded",
            "X-Requested-With": "XMLHttpRequest",
            "Accept": "application/json, text/javascript, */*; q=0.01",
            "Referer": (
                f"{settings.JW_BASE_URL}/student/courseSelect/selectCourse/index"
            ),
        }

        check_resp = await client.post(check_url, content=check_data, headers=check_headers)
        check_result = check_resp.json()
        result = (
            check_result.get("result", "")
            if isinstance(check_result, dict)
            else str(check_result)
        )

        # 3a) 会话过期
        if "/logout" in result:
            return SingleSelectResult(
                course_code=course_code,
                seq_code=seq_code,
                success=False,
                message="会话已过期，请重新登录",
            )

        # 3b) 需要验证码
        if "验证码" in result:
            return SingleSelectResult(
                course_code=course_code,
                seq_code=seq_code,
                success=False,
                message="需要验证码",
                need_captcha=True,
            )

        # 3c) 验证失败
        if result != "ok":
            return SingleSelectResult(
                course_code=course_code,
                seq_code=seq_code,
                success=False,
                message=result or "选课验证失败",
            )

        # 4) 更新 tokenValue（教务系统每次验证后返回新 token）
        response_token = (
            check_result.get("token", "")
            if isinstance(check_result, dict)
            else ""
        )
        if response_token:
            token_value = response_token

        # 5) waitingfor — 实际提交
        submit_url = (
            f"{settings.JW_BASE_URL}/student/courseSelect/selectCourses/waitingfor"
        )
        submit_headers = {
            "Content-Type": "application/x-www-form-urlencoded",
            "X-Requested-With": "XMLHttpRequest",
            "Accept": "application/json, text/javascript, */*; q=0.01",
            "Referer": (
                f"{settings.JW_BASE_URL}/student/courseSelect/selectCourse/index"
            ),
        }
        submit_resp = await client.post(
            submit_url, data=form_data, headers=submit_headers,
        )

        ct = submit_resp.headers.get("content-type", "")

        if submit_resp.status_code in (200, 302):
            # JSON 响应
            if "json" in ct:
                try:
                    submit_result = submit_resp.json()
                except Exception:
                    submit_result = {}
                if isinstance(submit_result, dict):
                    msg = submit_result.get("result", "") or submit_result.get("message", "")
                    if msg == "ok":
                        return SingleSelectResult(
                            course_code=course_code,
                            seq_code=seq_code,
                            success=True,
                            message="选课成功",
                        )
                    return SingleSelectResult(
                        course_code=course_code,
                        seq_code=seq_code,
                        success=False,
                        message=msg or "选课失败",
                    )

            # HTML 响应 — 解析结果
            result_info = await _extract_selection_result(submit_resp.text, client)
            return SingleSelectResult(
                course_code=course_code,
                seq_code=seq_code,
                success=result_info["success"],
                message=result_info["message"],
            )

        # 非 200/302
        return SingleSelectResult(
            course_code=course_code,
            seq_code=seq_code,
            success=False,
            message=f"选课提交失败 (HTTP {submit_resp.status_code})",
        )

    except Exception as e:
        logger.error("Single select failed [%s_%s]: %s", course_code, seq_code, e)
        return SingleSelectResult(
            course_code=course_code,
            seq_code=seq_code,
            success=False,
            message=str(e),
        )


@router.get("/courses")
async def get_courses(
    request: Request,
    mode: str = Query("free", description="选课模式（free/plan/depart/school）"),
    keyword: Optional[str] = Query(None, description="关键词搜索（课程名/教师/课程号）"),
    campus: Optional[str] = Query(None, description="校区筛选"),
    teacher: Optional[str] = Query(None, description="教师名筛选"),
    department: Optional[str] = Query(None, description="开课院系筛选"),
    course_category: Optional[str] = Query(None, description="课程类别筛选"),
    hide_conflict: bool = Query(False, description="是否排除冲突课程"),
    sort_by: str = Query("default", description="排序方式（default/probability_desc/probability_asc）"),
    prob_min: float = Query(0.0, ge=0.0, le=1.0, description="选中概率下限"),
    prob_max: float = Query(1.0, ge=0.0, le=1.0, description="选中概率上限"),
    page: int = Query(1, ge=1, description="页码"),
    page_size: int = Query(50, ge=1, le=5000, description="每页条数"),
    skip_enrollments: bool = Query(False, description="是否跳过实时已选人数查询（批量获取全量课程时使用）"),
    my_major: Optional[str] = Query(None, description="用户自己的专业名称，用于过滤无法选择的课程"),
):
    """获取可选课程列表，支持多模式切换、筛选、概率排序、专业过滤和分页。"""
    session_id = request.session.get("sid")
    if not session_id or not await is_logged_in(session_id):
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    client = await client_manager.get_or_create(session_id)

    try:
        # 构建筛选参数 — 教务原生参数透传
        filters = {}
        if keyword:
            filters["keyword"] = keyword
        if campus:
            filters["campus"] = campus
        if teacher:
            filters["teacher"] = teacher
        if department:
            filters["department"] = department
        if course_category:
            filters["course_category"] = course_category
        if my_major:
            filters["my_major"] = my_major

        courses = await fetch_available_courses(
            client,
            mode=mode,
            **filters,
        )

        # 时间冲突筛选（基于时间段重叠，非仅课程号匹配）
        if hide_conflict:
            from scraper.schedule import fetch_user_schedule

            def _has_conflict(course, schedule_courses):
                """检查课程是否与已有课表存在真正的时间段重叠冲突"""
                for sc in schedule_courses:
                    for ts1 in course.time_slots:
                        for ts2 in sc.time_slots:
                            if ts1.weekday != ts2.weekday:
                                continue
                            # 时间段重叠检测 [start, start+duration)
                            ts1_end = ts1.start_period + ts1.duration
                            ts2_end = ts2.start_period + ts2.duration
                            if not (ts1_end <= ts2.start_period or ts2_end <= ts1.start_period):
                                return True
                return False

            try:
                schedule = await fetch_user_schedule(client)
                courses = [c for c in courses if not _has_conflict(c, schedule)]
            except Exception as e:
                logger.warning("冲突过滤失败（后端兜底）: %s", e)

        # 计算每门课程的选中概率（基于 courseList 原生 bkskyl 余量数据）
        def calc_prob(c):
            if c.capacity <= 0:
                return 0.0
            # 直选式：有余量则 100%，否则 0%
            if "直选" in c.selection_mode:
                return 1.0 if c.remaining > 0 else 0.0
            # 志愿式（随机抽取）：剩余比例作为概率
            ratio = c.remaining / c.capacity
            return max(0.0, min(1.0, ratio))

        for c in courses:
            c.selection_probability = calc_prob(c)

        # 按概率范围筛选
        courses = [c for c in courses if prob_min <= c.selection_probability <= prob_max]

        # 排序
        if sort_by == "probability_desc":
            courses.sort(key=lambda c: c.selection_probability, reverse=True)
        elif sort_by == "probability_asc":
            courses.sort(key=lambda c: c.selection_probability)

        # 分页
        total = len(courses)
        start = (page - 1) * page_size
        end = start + page_size
        page_items = courses[start:end]

        # ── 用 viewXkCount 补上当前页课程的实时已选人数 ──
        if not skip_enrollments:
            from scraper.courses import batch_fetch_enrollments
            await batch_fetch_enrollments(client, page_items)
        else:
            logger.debug("skip_enrollments=True, skipping viewXkCount calls")

        # 重新计算选中概率（用真实课余量）
        def calc_prob(c):
            if c.capacity <= 0:
                return 0.0
            if "直选" in c.selection_mode:
                return 1.0 if c.remaining > 0 else 0.0
            ratio = c.remaining / c.capacity
            return max(0.0, min(1.0, ratio))

        for c in page_items:
            c.selection_probability = calc_prob(c)

        # 重新按实际概率排序（实时数据可能改变了概率值）
        if sort_by == "probability_desc":
            page_items.sort(key=lambda c: c.selection_probability, reverse=True)
        elif sort_by == "probability_asc":
            page_items.sort(key=lambda c: c.selection_probability)

        return {
            "success": True,
            "data": {
                "items": page_items,
                "total": total,
                "page": page,
                "page_size": page_size,
            },
        }

    except Exception as e:
        logger.error("Failed to fetch courses: %s", e)
        return JSONResponse(
            status_code=502,
            content={
                "success": False,
                "error": "课程数据获取失败，教务系统暂时无法访问",
            },
        )


@router.post("/courses/refresh-enrollments")
async def refresh_enrollments(
    request: Request,
    body: RefreshEnrollmentRequest,
):
    """
    后台刷新指定课程的实时已选人数（不设请求间隔）。

    顺序逐个请求 viewXkCount API。
    客户端断开连接（翻页/切换筛选）则立即停止剩余请求。
    每门课程独立计算超时，一门超时不影响后续。

    Returns:
        成功查询到的课余量列表（截至断开时的部分结果）
    """
    session_id = request.session.get("sid")
    if not session_id or not await is_logged_in(session_id):
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    client = await client_manager.get_or_create(session_id)

    from scraper.courses import get_cached_plan_code, fetch_course_enrollment

    plan_code = get_cached_plan_code()
    updates: list[EnrollmentUpdate] = []

    for i, cid in enumerate(body.courses):
        # 检查客户端是否已断开（翻页/切换筛选会触发）
        if await request.is_disconnected():
            logger.info(
                "refresh_enrollments: client disconnected at %d/%d",
                i, len(body.courses),
            )
            break

        enrolled = await fetch_course_enrollment(
            client, plan_code, cid.course_code, cid.seq_code
        )
        if enrolled is not None:
            updates.append(EnrollmentUpdate(
                course_code=cid.course_code,
                seq_code=cid.seq_code,
                enrolled=enrolled,
            ))

    logger.info(
        "refresh_enrollments: %d/%d updated", len(updates), len(body.courses),
    )
    return {
        "success": True,
        "data": {"updates": updates},
    }


@router.get("/courses/filters")
async def get_course_filters(request: Request):
    """返回筛选选项（院系列表、课程类别列表等）。"""
    session_id = request.session.get("sid")
    if not session_id or not await is_logged_in(session_id):
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    from routers.proxy import _get_filter_options
    try:
        options = await _get_filter_options(request)
        return {"success": True, "data": options}
    except Exception as e:
        logger.error("Failed to get filter options: %s", e)
        return JSONResponse(
            status_code=502,
            content={"success": False, "error": "筛选选项获取失败"},
        )


@router.get("/courses/majors")
async def get_course_majors(request: Request):
    """
    从所有课程限制字段中提取唯一的专业名称列表。

    遍历缓存中的课程（若缓存不存在，先拉取一轮 free 模式），
    解析 xkxzsm 字段，提取所有提及的专业名称（含/排除均提取），
    去重后返回排序列表，用于前端自动补全。

    Returns:
        { "success": true, "data": ["专业A", "专业B", ...] }
    """
    session_id = request.session.get("sid")
    if not session_id or not await is_logged_in(session_id):
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    client = await client_manager.get_or_create(session_id)

    try:
        from scraper.courses import fetch_available_courses, extract_majors_from_courses
        from cache.cache_manager import CourseCache

        all_courses = []

        # 1) 从缓存获取所有模式的课程
        for mode in ("free", "plan", "depart", "school"):
            cached = CourseCache.get(mode)
            if cached:
                all_courses.extend(cached)

        # 2) 如果缓存为空，拉取 free 模式（数量最多）
        if not all_courses:
            courses = await fetch_available_courses(client, mode="free", force_refresh=False)
            all_courses.extend(courses)

        # 3) 提取专业名称
        majors = extract_majors_from_courses(all_courses)

        return {"success": True, "data": majors}

    except Exception as e:
        logger.error("Failed to extract majors: %s", e)
        return JSONResponse(
            status_code=502,
            content={"success": False, "error": "专业列表获取失败"},
        )


# ── 缓存管理 ──────────────────────────────────────────────


@router.get("/courses/cache")
async def get_cache_info(
    request: Request,
    mode: Optional[str] = Query(None, description="选课模式，不传则返回所有"),
):
    """返回缓存状态信息（缓存时间、过期时间、课程数等）。"""
    session_id = request.session.get("sid")
    if not session_id or not await is_logged_in(session_id):
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    from cache.cache_manager import CourseCache

    if mode:
        info = CourseCache.info(mode)
        return {"success": True, "data": info}
    else:
        infos = CourseCache.all_info()
        return {"success": True, "data": infos}


@router.delete("/courses/cache")
async def clear_cache(
    request: Request,
    mode: Optional[str] = Query(None, description="选课模式，不传则清除所有"),
):
    """清除后端磁盘缓存。"""
    session_id = request.session.get("sid")
    if not session_id or not await is_logged_in(session_id):
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    from cache.cache_manager import CourseCache

    count = CourseCache.delete(mode)
    return {
        "success": True,
        "data": {"deleted": count, "mode": mode or "all"},
    }


@router.patch("/courses/cache/enrollments")
async def update_cache_enrollments(
    request: Request,
    body: RefreshEnrollmentRequest,
):
    """
    批量更新缓存中课程的已选人数（不触发教务 API 请求）。

    仅更新 enrolled 字段，保留课程其他内容不变。
    遍历所有缓存文件执行更新。
    """
    session_id = request.session.get("sid")
    if not session_id or not await is_logged_in(session_id):
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    from cache.cache_manager import CourseCache

    updates = [u.model_dump() for u in body.courses]
    updated = CourseCache.update_enrollments(updates)

    logger.info("Cache enrollments updated: %d items", updated)
    return {
        "success": True,
        "data": {"updated": updated},
    }


@router.get("/courses/select/captcha")
async def get_select_captcha(request: Request):
    """
    获取选课验证码图片。

    从教务系统的 selectCourse 页面获取验证码图片，
    以 Base64 DataURL 格式返回，前端直接展示。
    """
    session_id = request.session.get("sid")
    if not session_id or not await is_logged_in(session_id):
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    client = await client_manager.get_or_create(session_id)

    try:
        import base64
        captcha_url = f"{settings.JW_BASE_URL}/student/courseSelect/selectCourse/getYzmPic"
        resp = await client.get(
            captcha_url,
            headers={
                "Referer": f"{settings.JW_BASE_URL}/student/courseSelect/selectCourse/index",
            },
            timeout=15,
        )
        img_b64 = base64.b64encode(resp.content).decode("utf-8")
        data_url = f"data:image/png;base64,{img_b64}"
        return JSONResponse(content={"success": True, "data": {"captcha": data_url}})
    except Exception as e:
        logger.error("Failed to fetch captcha: %s", e)
        return JSONResponse(
            status_code=502,
            content={"success": False, "error": "验证码获取失败"},
        )


@router.get("/courses/{course_code}")
async def get_course_detail(course_code: str, request: Request):
    """返回单门课程详情。"""
    session_id = request.session.get("sid")
    if not session_id or not await is_logged_in(session_id):
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    client = await client_manager.get_or_create(session_id)

    try:
        courses = await fetch_available_courses(client)
        for course in courses:
            if course.course_code == course_code:
                return {"success": True, "data": course}

        return JSONResponse(
            status_code=404,
            content={"success": False, "error": f"未找到课程: {course_code}"},
        )
    except Exception as e:
        logger.error("Failed to fetch course detail: %s", e)
        return JSONResponse(
            status_code=502,
            content={
                "success": False,
                "error": "课程数据获取失败，教务系统暂时无法访问",
            },
        )


@router.post("/courses/select")
async def select_course(request: Request, body: SelectCourseRequest):
    """
    选课提交（自动获取 tokenValue 和 fajhh）。

    流程：
    1. 若客户端未提供 fajhh，自动从教务页面获取
    2. 调用 _do_single_select 执行选课流程
    3. 返回与旧版一致的结果格式（保持向前兼容）
    """
    session_id = request.session.get("sid")
    if not session_id or not await is_logged_in(session_id):
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    client = await client_manager.get_or_create(session_id)

    try:
        fajhh = body.fajhh or await _fetch_fajhh(client)
        result = await _do_single_select(
            client,
            body.course_code,
            body.seq_code,
            fajhh,
            body.input_code,
            body.deal_type or "5",
        )

        if result.success:
            return {"success": True, "data": {"message": result.message}}
        else:
            return {"success": False, "error": result.message}

    except Exception as e:
        logger.error("Course selection failed: %s", e)
        return JSONResponse(
            status_code=502,
            content={"success": False, "error": f"选课请求失败: {str(e)}"},
        )


@router.post("/courses/select-batch")
async def select_courses_batch(request: Request, body: BatchSelectCourseRequest):
    """
    批量选课 — 选多门课程后一键提交。

    流程：
    1. 自动获取 fajhh（方案计划号，全局复用）
    2. 逐课程获取独立 tokenValue + 执行选课
    3. 每门课程单独返回结果，一门失败不影响后续
    4. 返回每门课程的选课结果列表

    Notes:
    - 每门课程独立获取 tokenValue 避免教务系统 token 复用冲突
    - 需要验证码的课程标记 need_captcha=true，仍继续处理后续课程
    - 适用于"先勾选多门 → 一键提交"的 UI 流程
    """
    session_id = request.session.get("sid")
    if not session_id or not await is_logged_in(session_id):
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    client = await client_manager.get_or_create(session_id)

    try:
        fajhh = await _fetch_fajhh(client)
        results: list[SingleSelectResult] = []

        for i, item in enumerate(body.courses):
            result = await _do_single_select(
                client,
                item.course_code,
                item.seq_code,
                fajhh,
                body.input_code,
                body.deal_type or "5",
            )
            results.append(result)
            logger.info(
                "Batch select [%d/%d]: %s_%s → success=%s, msg=%s",
                i + 1, len(body.courses),
                item.course_code, item.seq_code,
                result.success, result.message[:60],
            )

        success_count = sum(1 for r in results if r.success)
        need_captcha_count = sum(1 for r in results if r.need_captcha)

        return {
            "success": True,
            "data": {
                "results": [r.model_dump() for r in results],
                "summary": {
                    "total": len(results),
                    "success": success_count,
                    "need_captcha": need_captcha_count,
                    "failed": len(results) - success_count - need_captcha_count,
                },
            },
        }

    except Exception as e:
        logger.error("Batch select failed: %s", e)
        return JSONResponse(
            status_code=502,
            content={"success": False, "error": f"批量选课请求失败: {str(e)}"},
        )


