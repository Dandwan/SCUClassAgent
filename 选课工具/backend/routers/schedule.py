"""
课表 API 路由

- GET /api/schedule — 返回当前用户的课表数据
- 若未登录（无教务会话），返回 401
"""

import logging

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from proxy.session import is_logged_in, client_manager
from scraper.schedule import fetch_user_schedule

logger = logging.getLogger(__name__)
router = APIRouter()


@router.get("/schedule")
async def get_schedule(request: Request):
    """获取当前用户的课表数据。"""
    session_id = request.session.get("sid")
    if not session_id or not await is_logged_in(session_id):
        return JSONResponse(
            status_code=401,
            content={"success": False, "error": "未登录"},
        )

    client = await client_manager.get_or_create(session_id)

    try:
        courses = await fetch_user_schedule(client)
        return {"success": True, "data": courses}
    except Exception as e:
        logger.error("Failed to fetch schedule: %s", e)
        return JSONResponse(
            status_code=502,
            content={
                "success": False,
                "error": "课表数据获取失败，教务系统暂时无法访问",
            },
        )
