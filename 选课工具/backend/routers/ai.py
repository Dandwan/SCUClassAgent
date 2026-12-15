"""AI 上游设置 API（任务 006 s3）。

端点（统一挂在 ``/api`` 下，响应沿用 ``{success, data, error}``）：

- ``GET    /ai/providers``                   上游列表（脱敏）
- ``POST   /ai/providers``                   新建上游
- ``PATCH  /ai/providers/{provider_id}``     更新上游
- ``DELETE /ai/providers/{provider_id}``     删除上游（删除 active 后允许无 active）
- ``POST   /ai/providers/{provider_id}/activate`` 启用指定上游（单 active）
- ``POST   /ai/providers/test``              最小 chat/tools 探测

安全：响应、错误信息与日志均不包含明文或密文 Key；连接测试不记录请求体。
"""

from __future__ import annotations

import json
import logging
import time
import uuid
from typing import AsyncIterator, Optional, Tuple

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from ai import agent, providers
from ai.crypto import CryptoError
from plans.store import get_client_id, get_session_id
from proxy.session import client_manager, is_logged_in

logger = logging.getLogger(__name__)
router = APIRouter()

# 连接测试超时（秒）。
_PROBE_TIMEOUT = 15.0

_STATUS_MESSAGES = {
    400: "上游拒绝请求，请检查模型与参数",
    401: "认证失败，请检查 API Key",
    403: "无权访问该上游",
    404: "接口不存在，请检查 base_url",
    429: "上游限流，请稍后重试",
}


# ── 辅助函数 ─────────────────────────────────────────────────


def _error(status_code: int, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={"success": False, "error": message},
    )


def _ok(data):
    return {"success": True, "data": data}


def _probe_payload(model: str) -> dict:
    """强制模型调用一个无副作用的 noop 工具，用于探测原生 tools 支持。"""
    return {
        "model": model,
        "messages": [
            {
                "role": "user",
                "content": "请调用 noop 工具，把参数 ping 设为 ok。",
            }
        ],
        "tools": [
            {
                "type": "function",
                "function": {
                    "name": "noop",
                    "description": "无副作用探测工具",
                    "parameters": {
                        "type": "object",
                        "properties": {"ping": {"type": "string"}},
                        "required": ["ping"],
                    },
                },
            }
        ],
        "tool_choice": {"type": "function", "function": {"name": "noop"}},
        "max_tokens": 32,
        "temperature": 0,
        "stream": False,
    }


def _has_tool_call(payload) -> bool:
    if not isinstance(payload, dict):
        return False
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        return False
    message = choices[0].get("message") if isinstance(choices[0], dict) else None
    if not isinstance(message, dict):
        return False
    tool_calls = message.get("tool_calls")
    return isinstance(tool_calls, list) and len(tool_calls) > 0


def _elapsed_ms(started: float) -> int:
    return int((time.perf_counter() - started) * 1000)


async def _probe_tools(
    base_url: str, model: str, api_key: str
) -> providers.AiProviderTestResult:
    """对上游做一次最小 chat/tools 探测；不返回上游原始响应。"""
    url = f"{base_url.rstrip('/')}/chat/completions"
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    started = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=_PROBE_TIMEOUT) as client:
            response = await client.post(
                url, json=_probe_payload(model), headers=headers
            )
    except httpx.TimeoutException:
        return providers.AiProviderTestResult(
            ok=False,
            supports_tools=False,
            message="连接超时",
            latency_ms=_elapsed_ms(started),
        )
    except httpx.HTTPError:
        return providers.AiProviderTestResult(
            ok=False,
            supports_tools=False,
            message="无法连接到上游",
            latency_ms=_elapsed_ms(started),
        )

    latency = _elapsed_ms(started)
    if response.status_code != 200:
        message = _STATUS_MESSAGES.get(
            response.status_code, f"上游返回 HTTP {response.status_code}"
        )
        return providers.AiProviderTestResult(
            ok=False,
            supports_tools=False,
            status_code=response.status_code,
            message=message,
            latency_ms=latency,
        )

    try:
        payload = response.json()
    except ValueError:
        return providers.AiProviderTestResult(
            ok=False,
            supports_tools=False,
            status_code=response.status_code,
            message="上游返回了非 JSON 响应",
            latency_ms=latency,
        )

    supports_tools = _has_tool_call(payload)
    return providers.AiProviderTestResult(
        ok=True,
        supports_tools=supports_tools,
        status_code=response.status_code,
        message=(
            "连接成功，支持原生 tools"
            if supports_tools
            else "上游可访问，但未返回工具调用（可能不支持原生 tools）"
        ),
        latency_ms=latency,
    )


async def _resolve_test_target(
    client_id: str, body: providers.AiProviderTestRequest
) -> Optional[Tuple[str, str, Optional[str]]]:
    base_url = body.base_url
    model = body.model
    api_key = body.api_key
    if body.provider_id:
        config = await providers.get_provider_config(client_id, body.provider_id)
        base_url = base_url or config.base_url
        model = model or config.model
        if api_key is None:
            api_key = config.api_key
    if not base_url or not model:
        return None
    return base_url, model, api_key


# ── 上游 CRUD ────────────────────────────────────────────────


@router.get("/ai/providers")
async def list_providers(request: Request):
    """返回当前客户端的全部上游（不含 Key）。"""
    return _ok(await providers.list_providers(get_client_id(request)))


@router.post("/ai/providers")
async def create_provider(request: Request, body: providers.AiProviderCreate):
    """新建上游；API Key 仅加密落盘。"""
    try:
        provider = await providers.create_provider(get_client_id(request), body)
    except CryptoError as exc:
        logger.error("Failed to encrypt provider key: %s", exc)
        return _error(500, "API Key 加密保存失败，请检查本机主密钥")
    return _ok(provider)


@router.post("/ai/providers/test")
async def test_provider(request: Request, body: providers.AiProviderTestRequest):
    """用已保存或临时配置做一次最小 chat/tools 探测。"""
    client_id = get_client_id(request)
    try:
        target = await _resolve_test_target(client_id, body)
    except providers.ProviderNotFoundError:
        return _error(404, "上游不存在")
    except CryptoError as exc:
        logger.error("Failed to decrypt provider key for test: %s", exc)
        return _error(500, "API Key 解密失败，请检查本机主密钥")

    if target is None:
        return _error(400, "请提供 base_url 与 model，或选择已保存的上游")
    base_url, model, api_key = target
    if not api_key:
        return _error(400, "未提供 API Key，无法测试连接")

    result = await _probe_tools(base_url, model, api_key)
    return _ok(result)


@router.patch("/ai/providers/{provider_id}")
async def update_provider(
    request: Request, provider_id: str, body: providers.AiProviderUpdate
):
    """更新上游字段；仅更新显式提供的字段。"""
    if not body.model_dump(exclude_unset=True):
        return _error(400, "没有可更新的字段")
    try:
        provider = await providers.update_provider(
            get_client_id(request), provider_id, body
        )
    except providers.ProviderNotFoundError:
        return _error(404, "上游不存在")
    except CryptoError as exc:
        logger.error("Failed to encrypt provider key: %s", exc)
        return _error(500, "API Key 加密保存失败，请检查本机主密钥")
    return _ok(provider)


@router.delete("/ai/providers/{provider_id}")
async def delete_provider(request: Request, provider_id: str):
    """删除上游；删除 active 后允许当前客户端没有 active。"""
    try:
        await providers.delete_provider(get_client_id(request), provider_id)
    except providers.ProviderNotFoundError:
        return _error(404, "上游不存在")
    return _ok({"deleted": True})


@router.post("/ai/providers/{provider_id}/activate")
async def activate_provider(request: Request, provider_id: str):
    """启用指定上游，并关闭同客户端其他上游。"""
    try:
        provider = await providers.activate_provider(
            get_client_id(request), provider_id
        )
    except providers.ProviderNotFoundError:
        return _error(404, "上游不存在")
    return _ok(provider)


# ── Agent 对话（任务 006 s4）─────────────────────────────────
# 手写 SSE，不新增依赖；事件：start/delta/tool_call/tool_result/ask_user/done/error。


class ChatRequest(BaseModel):
    """一次对话请求；conversation_id 缺省时由服务端生成。"""

    conversation_id: Optional[str] = Field(
        None, max_length=64, description="会话 ID（缺省自动生成）"
    )
    message: str = Field(..., min_length=1, max_length=8000, description="用户消息")


def _sse(event: str, data: dict) -> str:
    payload = json.dumps(data, ensure_ascii=False, default=str)
    return f"event: {event}\ndata: {payload}\n\n"


async def _sse_stream(events: AsyncIterator[dict]) -> AsyncIterator[str]:
    try:
        async for item in events:
            yield _sse(item.get("event", "message"), item.get("data", {}))
    except agent.AgentError as exc:
        yield _sse("error", {"message": exc.message})
    except Exception as exc:  # pragma: no cover - 防御性兜底
        logger.exception("AI chat stream failed: %s", exc)
        yield _sse("error", {"message": "AI 对话处理失败，请稍后重试"})


_SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
}


def _jw_client_getter(request: Request):
    """构造按当前会话获取已登录教务客户端的异步 getter。"""

    async def getter():
        session_id = get_session_id(request)
        if not await is_logged_in(session_id):
            return None
        return await client_manager.get_or_create(session_id)

    return getter


@router.post("/ai/chat")
async def chat(request: Request, body: ChatRequest):
    """发起一轮 AI 对话，返回 SSE 流。"""
    client_id = get_client_id(request)
    conversation_id = (body.conversation_id or "").strip() or uuid.uuid4().hex
    try:
        agent.prepare_chat(client_id, conversation_id)
    except agent.AgentConversationConflict as exc:
        return _error(409, exc.message)

    stream = agent.start_chat(
        client_id,
        conversation_id,
        body.message,
        jw_client_getter=_jw_client_getter(request),
    )
    return StreamingResponse(
        _sse_stream(stream),
        media_type="text/event-stream",
        headers=_SSE_HEADERS,
    )


@router.post("/ai/conversations/{conversation_id}/answer")
async def answer_question(
    request: Request, conversation_id: str, body: agent.AskUserAnswer
):
    """回答 pending 的 ask_user 问题并恢复 SSE 流。"""
    client_id = get_client_id(request)
    try:
        _, pending = await agent.prepare_answer(client_id, conversation_id)
    except agent.AgentConversationNotFound as exc:
        return _error(404, exc.message)
    except agent.AgentConversationConflict as exc:
        return _error(409, exc.message)

    stream = agent.resume_chat(
        client_id,
        conversation_id,
        pending,
        body,
        jw_client_getter=_jw_client_getter(request),
    )
    return StreamingResponse(
        _sse_stream(stream),
        media_type="text/event-stream",
        headers=_SSE_HEADERS,
    )


@router.delete("/ai/conversations/{conversation_id}")
async def reset_conversation(request: Request, conversation_id: str):
    """清空会话（含 pending 问题与最近工具结果）。"""
    deleted = agent.reset_conversation(get_client_id(request), conversation_id)
    return _ok({"deleted": deleted, "conversation_id": conversation_id})
