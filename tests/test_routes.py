from __future__ import annotations

import unittest
from dataclasses import replace
from unittest.mock import patch

from backend import create_app
from backend.config import Config


class TestRoutes(unittest.TestCase):
    def setUp(self):
        base = Config.from_env()
        self.config = replace(base, rate_limit_search_rpm=2, rate_limit_read_rpm=5)
        self.app = create_app(self.config)
        self.client = self.app.test_client()

    def test_index_and_security_headers(self):
        resp = self.client.get("/")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(resp.headers.get("X-Frame-Options"), "DENY")

    def test_health_and_status_and_clear_cache(self):
        health = self.client.get("/api/health")
        self.assertEqual(health.status_code, 200)
        self.assertTrue(health.get_json()["ok"])

        status = self.client.get("/api/status")
        self.assertEqual(status.status_code, 200)
        self.assertIn("cache", status.get_json())

        cleared = self.client.post("/api/cache/clear")
        self.assertEqual(cleared.status_code, 200)
        self.assertTrue(cleared.get_json()["ok"])

    def test_search_rate_limit(self):
        fake = {"query": "test", "engine": "ddgs", "results": []}
        with patch.object(self.app.config["IJA_SEARCH_SERVICE"], "search", return_value=fake):
            self.assertEqual(self.client.post("/api/search", json={"query": "test"}).status_code, 200)
            self.assertEqual(self.client.post("/api/search", json={"query": "test"}).status_code, 200)
            limited = self.client.post("/api/search", json={"query": "test"})
            self.assertEqual(limited.status_code, 429)
            self.assertIn("Retry-After", limited.headers)

    def test_read_requires_url(self):
        resp = self.client.post("/api/read", json={})
        self.assertEqual(resp.status_code, 400)
        self.assertIn("error", resp.get_json())

    def test_llm_validation(self):
        no_msg = self.client.post("/api/llm", json={"provider": "openai", "model": "gpt-4.1"})
        self.assertEqual(no_msg.status_code, 400)

        no_key = self.client.post(
            "/api/llm",
            json={"provider": "openai", "model": "gpt-4.1", "messages": [{"role": "user", "content": "hi"}]},
        )
        self.assertEqual(no_key.status_code, 401)

    def test_unknown_api_route_returns_json_404(self):
        resp = self.client.get("/api/does-not-exist")
        self.assertEqual(resp.status_code, 404)
        self.assertEqual(resp.get_json()["error"], "Not found")


if __name__ == "__main__":
    unittest.main()
