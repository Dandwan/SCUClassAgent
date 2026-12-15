"""AI 上游存储与 API 测试（T5）。

覆盖：多上游 CRUD、单 active、删除 active 后无 active、GET 脱敏、
按 client_id 隔离、并发原子写、文件权限，以及连接测试（mock httpx）。
测试中的 Key 均为占位值，不涉及任何真实 API Key。
"""

import asyncio
import json
import stat
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.middleware.sessions import SessionMiddleware

from ai import providers
from config import settings
from routers import ai as ai_router

HEADERS = {"X-Client-Id": "client-ai-provider-0001"}
FAKE_KEY = "unit-test-api-key-abc123"


def _make_payload(
    name="上游 A",
    base_url="https://api.example.com/v1",
    model="model-a",
    api_key=FAKE_KEY,
):
    return providers.AiProviderCreate(
        name=name, base_url=base_url, model=model, api_key=api_key
    )


class StoreBase(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name) / "ai"
        self.root.mkdir(parents=True, exist_ok=True)

        self._orig_dir = settings.ai_config_dir
        self._orig_key = settings.ai_master_key_path
        self._orig_file = settings.ai_providers_file
        settings.ai_config_dir = str(self.root)
        settings.ai_master_key_path = str(self.root / "ai_master.key")
        settings.ai_providers_file = str(self.root / "ai_providers.json")
        self.addCleanup(self._restore_settings)

        self.cid = "client-ai-store-0001"

    def _restore_settings(self):
        settings.ai_config_dir = self._orig_dir
        settings.ai_master_key_path = self._orig_key
        settings.ai_providers_file = self._orig_file


class TestProviderStore(StoreBase):
    async def test_create_returns_public_without_key(self):
        provider = await providers.create_provider(self.cid, _make_payload())
        self.assertTrue(provider.has_api_key)
        self.assertFalse(provider.enabled)

        data = provider.model_dump()
        self.assertNotIn("api_key", data)
        self.assertNotIn("api_key_ciphertext", data)
        self.assertNotIn(FAKE_KEY, json.dumps(data, ensure_ascii=False))

        raw = Path(settings.ai_providers_file).read_text(encoding="utf-8")
        self.assertIn("api_key_ciphertext", raw)
        self.assertNotIn(FAKE_KEY, raw)

    async def test_file_permissions(self):
        await providers.create_provider(self.cid, _make_payload())
        path = Path(settings.ai_providers_file)
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(path.parent.stat().st_mode), 0o700)

    async def test_create_without_key_allowed(self):
        provider = await providers.create_provider(
            self.cid, _make_payload(api_key=None)
        )
        self.assertFalse(provider.has_api_key)

    async def test_update_fields_and_key(self):
        provider = await providers.create_provider(self.cid, _make_payload())
        updated = await providers.update_provider(
            self.cid,
            provider.id,
            providers.AiProviderUpdate(
                name="改名后", base_url="https://b.example.com/", model="model-b"
            ),
        )
        self.assertEqual(updated.name, "改名后")
        self.assertEqual(updated.base_url, "https://b.example.com")
        self.assertEqual(updated.model, "model-b")
        self.assertTrue(updated.has_api_key)

        new_key = "unit-test-api-key-new456"
        updated = await providers.update_provider(
            self.cid, provider.id, providers.AiProviderUpdate(api_key=new_key)
        )
        self.assertTrue(updated.has_api_key)
        active = await providers.activate_provider(self.cid, provider.id)
        self.assertTrue(active.enabled)
        config = await providers.get_active_provider(self.cid)
        self.assertEqual(config.api_key, new_key)

    async def test_update_clear_key(self):
        provider = await providers.create_provider(self.cid, _make_payload())
        updated = await providers.update_provider(
            self.cid, provider.id, providers.AiProviderUpdate(api_key="")
        )
        self.assertFalse(updated.has_api_key)

    async def test_update_missing_raises(self):
        with self.assertRaises(providers.ProviderNotFoundError):
            await providers.update_provider(
                self.cid, "missing", providers.AiProviderUpdate(name="x")
            )

    async def test_single_active_upstream(self):
        first = await providers.create_provider(self.cid, _make_payload(name="A"))
        second = await providers.create_provider(self.cid, _make_payload(name="B"))

        await providers.activate_provider(self.cid, first.id)
        listed = await providers.list_providers(self.cid)
        self.assertEqual(sum(1 for item in listed if item.enabled), 1)
        self.assertTrue(next(item for item in listed if item.id == first.id).enabled)

        await providers.activate_provider(self.cid, second.id)
        listed = await providers.list_providers(self.cid)
        self.assertEqual(sum(1 for item in listed if item.enabled), 1)
        flags = {item.id: item.enabled for item in listed}
        self.assertFalse(flags[first.id])
        self.assertTrue(flags[second.id])

        active = await providers.get_active_provider(self.cid)
        self.assertEqual(active.id, second.id)
        self.assertEqual(active.api_key, FAKE_KEY)
        self.assertNotIn(FAKE_KEY, repr(active))

    async def test_delete_active_leaves_none(self):
        provider = await providers.create_provider(self.cid, _make_payload())
        await providers.activate_provider(self.cid, provider.id)
        self.assertIsNotNone(await providers.get_active_provider(self.cid))

        self.assertTrue(await providers.delete_provider(self.cid, provider.id))
        self.assertIsNone(await providers.get_active_provider(self.cid))
        self.assertEqual(await providers.list_providers(self.cid), [])

    async def test_delete_missing_raises(self):
        with self.assertRaises(providers.ProviderNotFoundError):
            await providers.delete_provider(self.cid, "missing")

    async def test_activate_missing_raises(self):
        with self.assertRaises(providers.ProviderNotFoundError):
            await providers.activate_provider(self.cid, "missing")

    async def test_client_isolation(self):
        other = "client-ai-store-other"
        await providers.create_provider(self.cid, _make_payload(name="A"))
        await providers.create_provider(other, _make_payload(name="B"))

        mine = await providers.list_providers(self.cid)
        theirs = await providers.list_providers(other)
        self.assertEqual([item.name for item in mine], ["A"])
        self.assertEqual([item.name for item in theirs], ["B"])

    async def test_concurrent_create_is_atomic(self):
        await asyncio.gather(
            *[
                providers.create_provider(
                    self.cid,
                    _make_payload(name=f"上游 {index}", api_key=f"unit-test-key-{index}"),
                )
                for index in range(8)
            ]
        )
        listed = await providers.list_providers(self.cid)
        self.assertEqual(len(listed), 8)
        raw = json.loads(Path(settings.ai_providers_file).read_text(encoding="utf-8"))
        self.assertEqual(len(raw["clients"]), 1)

    async def test_corrupt_file_is_quarantined(self):
        path = Path(settings.ai_providers_file)
        path.write_text("{not-json", encoding="utf-8")
        self.assertEqual(await providers.list_providers(self.cid), [])
        self.assertTrue(list(self.root.glob("ai_providers.json.corrupt-*")))


class FakeResponse:
    def __init__(self, status_code=200, payload=None):
        self.status_code = status_code
        self._payload = payload if payload is not None else {}

    def json(self):
        return self._payload


class FakeAsyncClient:
    response = FakeResponse()
    last_call = None

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def post(self, url, json=None, headers=None):
        type(self).last_call = {"url": url, "json": json, "headers": headers}
        return type(self).response


def make_app() -> FastAPI:
    app = FastAPI()
    app.add_middleware(SessionMiddleware, secret_key="test-secret", max_age=None)
    app.include_router(ai_router.router, prefix="/api")
    return app


class ProviderRouterBase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name) / "ai"
        self.root.mkdir(parents=True, exist_ok=True)

        self._orig_dir = settings.ai_config_dir
        self._orig_key = settings.ai_master_key_path
        self._orig_file = settings.ai_providers_file
        settings.ai_config_dir = str(self.root)
        settings.ai_master_key_path = str(self.root / "ai_master.key")
        settings.ai_providers_file = str(self.root / "ai_providers.json")
        self.addCleanup(self._restore_settings)

        self.client = TestClient(make_app())
        FakeAsyncClient.response = FakeResponse()
        FakeAsyncClient.last_call = None

    def _restore_settings(self):
        settings.ai_config_dir = self._orig_dir
        settings.ai_master_key_path = self._orig_key
        settings.ai_providers_file = self._orig_file

    def create(self, **overrides):
        body = {
            "name": "上游 A",
            "base_url": "https://api.example.com/v1",
            "model": "model-a",
            "api_key": FAKE_KEY,
        }
        body.update(overrides)
        response = self.client.post("/api/ai/providers", json=body, headers=HEADERS)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["data"]


class TestProviderRouter(ProviderRouterBase):
    def test_create_list_redacts_key(self):
        provider = self.create()
        self.assertTrue(provider["has_api_key"])

        response = self.client.get("/api/ai/providers", headers=HEADERS)
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertTrue(payload["success"])
        self.assertEqual(len(payload["data"]), 1)
        item = payload["data"][0]
        self.assertEqual(
            set(item),
            {
                "id",
                "name",
                "base_url",
                "model",
                "enabled",
                "has_api_key",
                "created_at",
            },
        )
        self.assertNotIn(FAKE_KEY, response.text)
        self.assertNotIn("api_key_ciphertext", response.text)
        self.assertNotIn("api_key", item)

    def test_update_activate_delete(self):
        provider = self.create()
        pid = provider["id"]

        response = self.client.patch(
            f"/api/ai/providers/{pid}",
            json={"name": "新名字"},
            headers=HEADERS,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["data"]["name"], "新名字")

        response = self.client.post(
            f"/api/ai/providers/{pid}/activate", headers=HEADERS
        )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["data"]["enabled"])

        response = self.client.delete(f"/api/ai/providers/{pid}", headers=HEADERS)
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["data"]["deleted"])

        response = self.client.get("/api/ai/providers", headers=HEADERS)
        self.assertEqual(response.json()["data"], [])

    def test_delete_active_allows_no_active(self):
        provider = self.create()
        pid = provider["id"]
        self.client.post(f"/api/ai/providers/{pid}/activate", headers=HEADERS)
        response = self.client.delete(f"/api/ai/providers/{pid}", headers=HEADERS)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get("/api/ai/providers", headers=HEADERS).json()["data"], [])

    def test_missing_provider_returns_404(self):
        cases = [
            self.client.patch(
                "/api/ai/providers/missing", json={"name": "x"}, headers=HEADERS
            ),
            self.client.delete("/api/ai/providers/missing", headers=HEADERS),
            self.client.post("/api/ai/providers/missing/activate", headers=HEADERS),
            self.client.post(
                "/api/ai/providers/test",
                json={"provider_id": "missing"},
                headers=HEADERS,
            ),
        ]
        for response in cases:
            self.assertEqual(response.status_code, 404, response.text)

    def test_empty_patch_returns_400(self):
        provider = self.create()
        response = self.client.patch(
            f"/api/ai/providers/{provider['id']}", json={}, headers=HEADERS
        )
        self.assertEqual(response.status_code, 400)

    def test_invalid_base_url_returns_422(self):
        response = self.client.post(
            "/api/ai/providers",
            json={
                "name": "x",
                "base_url": "ftp://example.com",
                "model": "m",
                "api_key": FAKE_KEY,
            },
            headers=HEADERS,
        )
        self.assertEqual(response.status_code, 422)

    def test_connection_test_supports_tools(self):
        provider = self.create()
        FakeAsyncClient.response = FakeResponse(
            200,
            {
                "choices": [
                    {
                        "message": {
                            "tool_calls": [
                                {
                                    "type": "function",
                                    "function": {"name": "noop", "arguments": "{}"},
                                }
                            ]
                        }
                    }
                ]
            },
        )
        with mock.patch("routers.ai.httpx.AsyncClient", FakeAsyncClient):
            response = self.client.post(
                "/api/ai/providers/test",
                json={"provider_id": provider["id"]},
                headers=HEADERS,
            )
        self.assertEqual(response.status_code, 200)
        data = response.json()["data"]
        self.assertTrue(data["ok"])
        self.assertTrue(data["supports_tools"])
        self.assertEqual(data["status_code"], 200)
        self.assertIn("/chat/completions", FakeAsyncClient.last_call["url"])
        self.assertNotIn(FAKE_KEY, response.text)

    def test_connection_test_without_tool_calls(self):
        provider = self.create()
        FakeAsyncClient.response = FakeResponse(
            200, {"choices": [{"message": {"content": "hi"}}]}
        )
        with mock.patch("routers.ai.httpx.AsyncClient", FakeAsyncClient):
            response = self.client.post(
                "/api/ai/providers/test",
                json={"provider_id": provider["id"]},
                headers=HEADERS,
            )
        data = response.json()["data"]
        self.assertTrue(data["ok"])
        self.assertFalse(data["supports_tools"])

    def test_connection_test_auth_failure_is_safe(self):
        provider = self.create()
        FakeAsyncClient.response = FakeResponse(401, {"error": {"message": "bad"}})
        with mock.patch("routers.ai.httpx.AsyncClient", FakeAsyncClient):
            response = self.client.post(
                "/api/ai/providers/test",
                json={"provider_id": provider["id"]},
                headers=HEADERS,
            )
        data = response.json()["data"]
        self.assertFalse(data["ok"])
        self.assertFalse(data["supports_tools"])
        self.assertEqual(data["status_code"], 401)
        self.assertIn("认证失败", data["message"])
        self.assertNotIn(FAKE_KEY, response.text)

    def test_connection_test_with_explicit_config(self):
        FakeAsyncClient.response = FakeResponse(
            200,
            {
                "choices": [
                    {
                        "message": {
                            "tool_calls": [
                                {"type": "function", "function": {"name": "noop"}}
                            ]
                        }
                    }
                ]
            },
        )
        with mock.patch("routers.ai.httpx.AsyncClient", FakeAsyncClient):
            response = self.client.post(
                "/api/ai/providers/test",
                json={
                    "base_url": "https://api.example.com/v1",
                    "model": "model-direct",
                    "api_key": "unit-test-api-key-direct",
                },
                headers=HEADERS,
            )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["data"]["supports_tools"])
        self.assertEqual(FakeAsyncClient.last_call["json"]["model"], "model-direct")

    def test_connection_test_requires_key(self):
        provider = self.create(api_key=None)
        response = self.client.post(
            "/api/ai/providers/test",
            json={"provider_id": provider["id"]},
            headers=HEADERS,
        )
        self.assertEqual(response.status_code, 400)


if __name__ == "__main__":
    unittest.main()
