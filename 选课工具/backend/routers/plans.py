"""
模拟课表（计划）API 路由

提供计划 CRUD、课程项增删改、设置读写与首次进入的「当前课表」预置。
计划数据按客户端标识隔离，持久化在项目外运行目录（见 plans/store.py）。

响应统一沿用 {success, data, error}；错误码：
- 400 请求参数无效
- 401 需要登录（仅涉及教务数据的操作）
- 404 计划或课程项不存在
- 409 重复课程
- 422 课程无法解析（未知课程）或资格不可选且未强制
- 502 教务数据获取失败
"""

import logging
from typing import List, Optional

from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from config import settings
from models.schemas import (
    OptimizeRequest,
    Plan,
    PlanCreateRequest,
    PlanItemAddRequest,
    PlanItemPatchRequest,
    PlanItemReplaceRequest,
    PlanItemsBatchRequest,
    PlanPreviewRequest,
    PlanRenameRequest,
    PlanSettings,
)
from plans import store, tools
from plans.analysis import analyze_plan
from plans.course_resolver import resolve_plan_item, schedule_items
from plans.eligibility import apply_eligibility, evaluate_item
from plans.series import build_plan_series
from proxy.session import client_manager, is_logged_in

logger = logging.getLogger(__name__)
router = APIRouter()


# ── 辅助函数 ─────────────────────────────────────────────────


def _error(status_code: int, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={"success": False, "error": message},
    )


def _ok(data):
    return {"success": True, "data": data}


async def _with_current_eligibility(plan: Plan, client_id: str) -> Plan:
    """按当前设置重新评估资格，保证计划详情与分析结果一致（不落盘）。"""
    current = await store.get_settings(client_id)
    apply_eligibility(plan.items, current)
    return plan


async def _get_logged_in_client(request: Request):
    """返回已登录的教务客户端；未登录返回 None。"""
    session_id = store.get_session_id(request)
    if not await is_logged_in(session_id):
        return None
    return await client_manager.get_or_create(session_id)


# ── 计划 CRUD（静态路径须在 /plans/{plan_id} 之前声明） ───────


@router.get("/plans")
async def list_plans(request: Request):
    """返回当前客户端的计划摘要列表。"""
    return _ok(await store.list_plans(store.get_client_id(request)))


@router.post("/plans")
async def create_plan(request: Request, body: PlanCreateRequest):
    """新建计划；from_schedule 为 true 时用当前真实课表预置。"""
    client_id = store.get_client_id(request)
    items = None
    if body.from_schedule:
        client = await _get_logged_in_client(request)
        if client is None:
            return _error(401, "未登录，无法从课表创建计划")
        try:
            items = await schedule_items(client)
        except Exception as exc:
            logger.warning("Failed to load schedule for new plan: %s", exc)
            return _error(502, "课表数据获取失败，教务系统暂时无法访问")
        # 新建计划只带入预制课程（含「必修」的真实课表课程）。
        items = [item for item in items if item.prefab]

    plan = await store.create_plan(client_id, body.name, items)
    return _ok(await _with_current_eligibility(plan, client_id))


@router.post("/plans/ensure-default")
async def ensure_default_plan(request: Request):
    """首次进入时幂等生成「当前课表」；已存在计划时返回 created=false。"""
    client_id = store.get_client_id(request)
    client = await _get_logged_in_client(request)
    created, plan = await store.ensure_default_plan(client_id, client)
    if plan is not None:
        await _with_current_eligibility(plan, client_id)
    return _ok({"created": created, "plan": plan})


@router.get("/plans/settings")
async def get_plan_settings(request: Request):
    """返回当前客户端的计划设置（缺省时由配置填充）。"""
    return _ok(await store.get_settings(store.get_client_id(request)))


@router.put("/plans/settings")
async def update_plan_settings(request: Request, body: PlanSettings):
    """覆盖保存计划设置。"""
    normalized = await store.save_settings(store.get_client_id(request), body)
    return _ok(normalized)


@router.get("/plans/{plan_id}/select-preflight")
async def select_preflight(request: Request, plan_id: str):
    """一键选课只读预检：返回候选/跳过/失败清单，不写计划、不调用选课端点。

    声明在动态计划详情之前；只读取真实课表与计划，不做任何提交。
    """
    client_id = store.get_client_id(request)
    plan = await store.get_plan(client_id, plan_id)
    if plan is None:
        return _error(404, "计划不存在")

    client = await _get_logged_in_client(request)
    if client is None:
        return _error(401, "未登录，无法获取当前课表")

    try:
        result = await tools.select_preflight(
            client_id, plan_id, client=client
        )
    except store.PlanNotFoundError:
        return _error(404, "计划不存在")
    except tools.LoginRequiredError:
        return _error(401, "未登录，无法获取当前课表")
    except Exception as exc:
        logger.warning("Select preflight failed: %s", exc)
        return _error(502, "课表数据获取失败，教务系统暂时无法访问")
    return _ok(result)


@router.get("/plans/{plan_id}/series")
async def get_plan_series(
    request: Request,
    plan_id: str,
    day: Optional[List[str]] = Query(
        None, description="day 维度（可重复或逗号分隔）：all 或 1-7"
    ),
    period: Optional[List[str]] = Query(
        None, description="period 维度：all/morning/afternoon/evening"
    ),
    metric: Optional[List[str]] = Query(
        None, description="metric 维度：stress/periods/full_probability"
    ),
):
    """
    返回统计图使用的确定性周序列（任务 010 s4）。

    只读：不写计划、不访问教务；``day``/``period``/``metric`` 缺省时返回全部组合。
    需登录；维度取值非法返回 400，计划不存在返回 404。
    """
    if not await is_logged_in(store.get_session_id(request)):
        return _error(401, "未登录，无法获取计划周序列")

    client_id = store.get_client_id(request)
    plan = await store.get_plan(client_id, plan_id)
    if plan is None:
        return _error(404, "计划不存在")

    plan_settings = await store.get_settings(client_id)
    try:
        series = build_plan_series(
            plan,
            plan_settings,
            days=day,
            periods=period,
            metrics=metric,
        )
    except ValueError as exc:
        return _error(400, str(exc))
    return _ok(series)


@router.get("/plans/{plan_id}")
async def get_plan(request: Request, plan_id: str):
    """返回单个计划详情。"""
    client_id = store.get_client_id(request)
    plan = await store.get_plan(client_id, plan_id)
    if plan is None:
        return _error(404, "计划不存在")
    return _ok(await _with_current_eligibility(plan, client_id))


@router.get("/plans/{plan_id}/analysis")
async def get_plan_analysis(request: Request, plan_id: str):
    """
    对计划做确定性蒙特卡洛分析。

    迭代次数取全局配置 ``plan_analysis_iterations``（1-5000），
    计算在线程池中执行，不阻塞事件循环。
    """
    client_id = store.get_client_id(request)
    plan = await store.get_plan(client_id, plan_id)
    if plan is None:
        return _error(404, "计划不存在")

    plan_settings = await store.get_settings(client_id)
    try:
        analysis = await run_in_threadpool(
            analyze_plan,
            plan,
            plan_settings,
            settings.plan_analysis_iterations,
        )
    except ValueError as exc:
        return _error(400, str(exc))
    return _ok(analysis)


@router.patch("/plans/{plan_id}")
async def rename_plan(request: Request, plan_id: str, body: PlanRenameRequest):
    """重命名计划。"""
    plan = await store.rename_plan(
        store.get_client_id(request), plan_id, body.name
    )
    if plan is None:
        return _error(404, "计划不存在")
    return _ok(plan)


@router.delete("/plans/{plan_id}")
async def delete_plan(request: Request, plan_id: str):
    """删除计划。"""
    deleted = await store.delete_plan(store.get_client_id(request), plan_id)
    if not deleted:
        return _error(404, "计划不存在")
    return _ok({"deleted": True})


@router.post("/plans/{plan_id}/duplicate")
async def duplicate_plan(request: Request, plan_id: str):
    """复制计划。"""
    client_id = store.get_client_id(request)
    plan = await store.duplicate_plan(client_id, plan_id)
    if plan is None:
        return _error(404, "计划不存在")
    return _ok(await _with_current_eligibility(plan, client_id))


# ── 课程项 ───────────────────────────────────────────────────


@router.post("/plans/{plan_id}/items")
async def add_plan_item(
    request: Request, plan_id: str, body: PlanItemAddRequest
):
    """向计划添加课程；重复 409，未知课程 422。"""
    client_id = store.get_client_id(request)
    plan = await store.get_plan(client_id, plan_id)
    if plan is None:
        return _error(404, "计划不存在")

    if any(
        i.course_code == body.course_code and i.seq_code == body.seq_code
        for i in plan.items
    ):
        return _error(409, "课程已在计划中")

    client = await _get_logged_in_client(request)
    if client is None:
        return _error(401, "未登录，无法解析课程")

    try:
        item = await resolve_plan_item(client, body.course_code, body.seq_code)
    except Exception as exc:
        logger.warning(
            "Failed to resolve course %s_%s: %s",
            body.course_code, body.seq_code, exc,
        )
        return _error(502, "课程数据获取失败，教务系统暂时无法访问")

    if item is None:
        return _error(422, "未知课程或课序号")

    # 资格判定：force 只跳过「是否允许加入」，仍保留真实资格与原因用于展示。
    plan_settings = await store.get_settings(client_id)
    selectable, reasons = evaluate_item(item, plan.items, plan_settings)
    item.selectable = selectable
    item.select_reasons = reasons
    item.forced = body.force
    if not selectable and not body.force:
        detail = "；".join(reasons) or "不满足选课条件"
        return _error(422, f"课程不可选：{detail}（可使用 force 强制加入）")

    try:
        updated = await store.add_item(client_id, plan_id, item)
    except store.DuplicateItemError:
        return _error(409, "课程已在计划中")
    except store.PlanNotFoundError:
        return _error(404, "计划不存在")
    return _ok(await _with_current_eligibility(updated, client_id))


@router.delete("/plans/{plan_id}/items/{course_code}/{seq_code}")
async def remove_plan_item(
    request: Request, plan_id: str, course_code: str, seq_code: str
):
    """从计划移除课程项。"""
    client_id = store.get_client_id(request)
    try:
        plan = await store.remove_item(
            client_id, plan_id, course_code, seq_code
        )
    except store.PlanNotFoundError:
        return _error(404, "计划不存在")
    except store.ItemNotFoundError:
        return _error(404, "课程不在计划中")
    return _ok(await _with_current_eligibility(plan, client_id))


@router.patch("/plans/{plan_id}/items/{course_code}/{seq_code}")
async def patch_plan_item(
    request: Request,
    plan_id: str,
    course_code: str,
    seq_code: str,
    body: PlanItemPatchRequest,
):
    """更新课程项的锁定/必选/强制/预制状态。"""
    if (
        body.locked is None
        and body.required is None
        and body.forced is None
        and body.prefab is None
    ):
        return _error(400, "没有可更新的字段")

    client_id = store.get_client_id(request)
    try:
        plan = await store.patch_item(
            client_id,
            plan_id,
            course_code,
            seq_code,
            locked=body.locked,
            required=body.required,
            forced=body.forced,
            prefab=body.prefab,
        )
    except store.PlanNotFoundError:
        return _error(404, "计划不存在")
    except store.ItemNotFoundError:
        return _error(404, "课程不在计划中")
    return _ok(await _with_current_eligibility(plan, client_id))


# ── 通用工具层端点（任务 006 s1）─────────────────────────────
# 只读预览、批量增删/替换、派生指标与通用优化。均不触碰真实选课。


@router.post("/plans/{plan_id}/preview")
async def preview_plan_item(
    request: Request, plan_id: str, body: PlanPreviewRequest
):
    """只读预览把课程加入计划的影响，不写存储。"""
    client_id = store.get_client_id(request)
    plan = await store.get_plan(client_id, plan_id)
    if plan is None:
        return _error(404, "计划不存在")

    client = await _get_logged_in_client(request)
    if client is None:
        return _error(401, "未登录，无法解析课程")

    try:
        item = await resolve_plan_item(
            client, body.course_code, body.seq_code
        )
    except Exception as exc:
        logger.warning(
            "Failed to resolve course for preview %s_%s: %s",
            body.course_code, body.seq_code, exc,
        )
        return _error(502, "课程数据获取失败，教务系统暂时无法访问")
    if item is None:
        return _error(422, "未知课程或课序号")

    plan_settings = await store.get_settings(client_id)
    return _ok(tools.preview_add(plan, item, plan_settings))


@router.post("/plans/{plan_id}/items/batch")
async def batch_plan_items(
    request: Request, plan_id: str, body: PlanItemsBatchRequest
):
    """批量加课；replace=true 时用该列表替换计划内全部课程。"""
    client_id = store.get_client_id(request)
    client = await _get_logged_in_client(request)
    if client is None:
        return _error(401, "未登录，无法解析课程")

    try:
        plan = await tools.add_items(
            client_id,
            plan_id,
            body.items,
            replace=body.replace,
            client=client,
        )
    except store.PlanNotFoundError:
        return _error(404, "计划不存在")
    except store.DuplicateItemError:
        return _error(409, "课程已在计划中")
    except tools.CourseResolutionError:
        return _error(422, "未知课程或课序号")
    except tools.IneligibleItemError as exc:
        return _error(422, str(exc))
    except Exception as exc:
        logger.warning("Batch add items failed: %s", exc)
        return _error(502, "课程数据获取失败，教务系统暂时无法访问")
    return _ok(await _with_current_eligibility(plan, client_id))


@router.post("/plans/{plan_id}/items/remove-batch")
async def batch_remove_plan_items(
    request: Request, plan_id: str, body: PlanItemsBatchRequest
):
    """批量移除计划内课程。"""
    client_id = store.get_client_id(request)
    identifiers = [(item.course_code, item.seq_code) for item in body.items]
    try:
        plan = await tools.remove_items(client_id, plan_id, identifiers)
    except store.PlanNotFoundError:
        return _error(404, "计划不存在")
    except store.ItemNotFoundError:
        return _error(404, "课程不在计划中")
    return _ok(await _with_current_eligibility(plan, client_id))


@router.post("/plans/{plan_id}/items/replace")
async def replace_plan_item(
    request: Request, plan_id: str, body: PlanItemReplaceRequest
):
    """用一门新课程替换计划内的指定课程。"""
    client_id = store.get_client_id(request)
    client = await _get_logged_in_client(request)
    if client is None:
        return _error(401, "未登录，无法解析课程")

    try:
        plan = await tools.replace_item(
            client_id,
            plan_id,
            body.old_course_code,
            body.old_seq_code,
            body,
            client=client,
        )
    except store.PlanNotFoundError:
        return _error(404, "计划不存在")
    except store.ItemNotFoundError:
        return _error(404, "课程不在计划中")
    except store.DuplicateItemError:
        return _error(409, "课程已在计划中")
    except tools.CourseResolutionError:
        return _error(422, "未知课程或课序号")
    except tools.IneligibleItemError as exc:
        return _error(422, str(exc))
    except Exception as exc:
        logger.warning("Replace item failed: %s", exc)
        return _error(502, "课程数据获取失败，教务系统暂时无法访问")
    return _ok(await _with_current_eligibility(plan, client_id))


@router.get("/plans/{plan_id}/metrics")
async def get_plan_metrics(
    request: Request, plan_id: str, week: Optional[int] = None
):
    """返回计划派生指标；week 给定时只统计该周生效的课程。"""
    client_id = store.get_client_id(request)
    try:
        metrics = await tools.plan_metrics(client_id, plan_id, week=week)
    except store.PlanNotFoundError:
        return _error(404, "计划不存在")
    return _ok(metrics)


# ── 版本历史端点（任务 006 s2）───────────────────────────────


@router.get("/plans/{plan_id}/versions")
async def list_plan_versions(request: Request, plan_id: str):
    """返回计划版本摘要列表（最新在前，不含完整快照）。"""
    client_id = store.get_client_id(request)
    try:
        versions = await store.list_versions(client_id, plan_id)
    except store.PlanNotFoundError:
        return _error(404, "计划不存在")
    return _ok(versions)


@router.post("/plans/{plan_id}/versions/{version_id}/restore")
async def restore_plan_version(
    request: Request, plan_id: str, version_id: str
):
    """把计划回滚到指定版本；回滚本身生成一条新版本。"""
    client_id = store.get_client_id(request)
    try:
        plan = await store.restore_version(client_id, plan_id, version_id)
    except store.PlanNotFoundError:
        return _error(404, "计划不存在")
    except store.VersionNotFoundError:
        return _error(404, "版本不存在")
    return _ok(await _with_current_eligibility(plan, client_id))


@router.post("/plans/{plan_id}/optimize")
async def optimize_plan(
    request: Request, plan_id: str, body: OptimizeRequest
):
    """通用约束优化：返回候选组合与指标（apply 写回依赖 s2 版本历史）。"""
    client_id = store.get_client_id(request)
    client = await _get_logged_in_client(request)
    if client is None:
        return _error(401, "未登录，无法获取候选课程")

    try:
        result = await tools.optimize_plan(
            client_id, plan_id, body, client=client
        )
    except store.PlanNotFoundError:
        return _error(404, "计划不存在")
    except tools.LoginRequiredError:
        return _error(401, "未登录，无法获取候选课程")
    except Exception as exc:
        logger.warning("Optimize plan failed: %s", exc)
        return _error(502, "课程数据获取失败，教务系统暂时无法访问")
    return _ok(result)
