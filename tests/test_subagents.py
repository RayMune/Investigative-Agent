from __future__ import annotations

import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from unittest.mock import patch

from backend import create_app
from backend.config import Config
from backend.errors import ApiError
from backend.subagents import (
    SubagentRegistry,
    SubagentRunner,
    extract_key_excerpts,
    list_roles,
    plan_subagent_tasks,
)


class TestSubagentPlanning(unittest.TestCase):
    def test_list_roles_returns_expected_defaults(self):
        roles = list_roles()
        ids = {r["id"] for r in roles}
        self.assertTrue({"web_scout", "news_monitor", "fact_checker", "entity_profiler", "archive_hunter"}.issubset(ids))

    def test_plan_rejects_empty_query_and_unknown_role(self):
        with self.assertRaises(ApiError):
            plan_subagent_tasks("   ")
        with self.assertRaises(ApiError):
            plan_subagent_tasks("shell companies", role_ids=["nonexistent_role"])

    def test_plan_builds_specialized_queries_and_clamps(self):
        config = replace(Config.from_env(), subagent_max_count=3, subagent_max_results=5, subagent_max_pages=2)
        tasks = plan_subagent_tasks(
            query="offshore payments",
            role_ids=["news_monitor", "entity_profiler", "archive_hunter", "web_scout"],
            entity="Acme Holdings",
            sites=["https://reuters.com/world"],
            timelimit="w",
            max_results=20,
            max_pages=10,
            config=config,
        )
        self.assertEqual(len(tasks), 3)
        self.assertEqual(tasks[0]["search_kind"], "news")
        self.assertEqual(tasks[0]["timelimit"], "w")
        self.assertEqual(tasks[0]["max_results"], 5)
        self.assertEqual(tasks[0]["max_pages"], 2)
        self.assertEqual(tasks[0]["sites"], ["reuters.com"])
        self.assertIn("Acme Holdings", tasks[1]["effective_query"])
        self.assertIn("filetype:pdf", tasks[2]["effective_query"])

    def test_extract_key_excerpts(self):
        pages = [
            {
                "ok": True,
                "url": "https://example.com/a",
                "site": "example.com",
                "title": "Audit",
                "text": (
                    "The audit report confirmed offshore transfers totaling 4.2 million dollars in 2024. "
                    "Weather in the capital remained mild throughout the afternoon."
                ),
            }
        ]
        excerpts = extract_key_excerpts("offshore transfers audit", pages, limit=2)
        self.assertEqual(len(excerpts), 1)
        self.assertIn("4.2 million", excerpts[0]["text"])


class TestSubagentRunner(unittest.TestCase):
    def setUp(self):
        self.config = Config.from_env()
        self.pool = ThreadPoolExecutor(max_workers=4)
        self.registry = SubagentRegistry(max_jobs=10)

    def tearDown(self):
        self.pool.shutdown(wait=True)

    def test_parallel_run_deduplicates_sources_and_handles_partial_failure(self):
        shared_url = "https://example.com/shared"
        shared_page = {
            "ok": True,
            "url": shared_url,
            "site": "example.com",
            "title": "Shared Report",
            "date": "2026-01-10",
            "via": "direct",
            "chars": 120,
            "text": "The tribunal reviewed offshore transfers connected to Acme Holdings across three accounts.",
        }

        class FakeSearch:
            def search(self, query, max_results, sites, kind, region, timelimit):
                if kind == "news":
                    raise RuntimeError("news engine down")
                return {
                    "query": query,
                    "engine": "ddgs",
                    "results": [{"title": "Shared", "url": shared_url, "site": "example.com", "snippet": "s"}],
                }

        class FakeReader:
            def read_many(self, urls, max_chars, archive):
                return [dict(shared_page)]

        runner = SubagentRunner(self.config, FakeSearch(), FakeReader(), self.pool, self.registry)
        tasks = plan_subagent_tasks("offshore transfers", role_ids=["web_scout", "fact_checker", "news_monitor"], config=self.config)
        result = runner.run_sync(tasks)

        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["summary"]["completed"], 2)
        self.assertEqual(result["summary"]["failed"], 1)
        self.assertEqual(len(result["unique_sources"]), 1)
        self.assertEqual(set(result["unique_sources"][0]["roles"]), {"web_scout", "fact_checker"})

    def test_registry_evicts_oldest_jobs(self):
        registry = SubagentRegistry(max_jobs=2)
        j1 = registry.create("q1", [])
        j2 = registry.create("q2", [])
        j3 = registry.create("q3", [])
        self.assertIsNone(registry.get(j1["id"]))
        self.assertIsNotNone(registry.get(j2["id"]))
        self.assertIsNotNone(registry.get(j3["id"]))


class TestSubagentRoutes(unittest.TestCase):
    def setUp(self):
        base = Config.from_env()
        self.config = replace(base, rate_limit_subagent_rpm=2)
        self.app = create_app(self.config)
        self.client = self.app.test_client()

    def test_roles_endpoint(self):
        resp = self.client.get("/api/subagents/roles")
        self.assertEqual(resp.status_code, 200)
        data = resp.get_json()
        self.assertGreaterEqual(len(data["roles"]), 5)
        self.assertIn("max_count", data["limits"])

    def test_run_dispatch_jobs_and_rate_limit(self):
        fake_page = {
            "ok": True,
            "url": "https://example.org/story",
            "site": "example.org",
            "title": "Story",
            "via": "direct",
            "chars": 100,
            "text": "The company filing listed two directors involved in the offshore restructuring deal.",
        }
        fake_search = {
            "query": "offshore restructuring",
            "engine": "ddgs",
            "results": [{"title": "Story", "url": "https://example.org/story", "site": "example.org", "snippet": "s"}],
        }
        with (
            patch.object(self.app.config["IJA_SEARCH_SERVICE"], "search", return_value=fake_search),
            patch.object(self.app.config["IJA_PAGE_READER"], "read_many", return_value=[fake_page]),
        ):
            run_resp = self.client.post(
                "/api/subagents/run",
                json={"query": "offshore restructuring", "roles": ["web_scout"]},
            )
            self.assertEqual(run_resp.status_code, 200)
            run_data = run_resp.get_json()
            self.assertEqual(run_data["status"], "completed")
            self.assertEqual(len(run_data["unique_sources"]), 1)

            disp_resp = self.client.post(
                "/api/subagents/dispatch",
                json={"query": "offshore restructuring", "roles": ["web_scout"]},
            )
            self.assertEqual(disp_resp.status_code, 202)
            job_id = disp_resp.get_json()["id"]

            for _ in range(20):
                detail = self.client.get(f"/api/subagents/jobs/{job_id}")
                if detail.get_json()["status"] != "running":
                    break
                time.sleep(0.05)
            self.assertEqual(detail.status_code, 200)

            limited = self.client.post("/api/subagents/run", json={"query": "again"})
            self.assertEqual(limited.status_code, 429)

        jobs = self.client.get("/api/subagents/jobs")
        self.assertEqual(jobs.status_code, 200)
        self.assertGreaterEqual(len(jobs.get_json()["jobs"]), 2)

        missing = self.client.get("/api/subagents/jobs/job-missing")
        self.assertEqual(missing.status_code, 404)


if __name__ == "__main__":
    unittest.main()
