from __future__ import annotations

import unittest
from unittest.mock import patch

from backend.cache import TTLCache
from backend.config import Config
from backend.errors import ApiError
from backend.search import SearchService


class TestSearchService(unittest.TestCase):
    def setUp(self):
        self.config = Config.from_env()
        self.cache = TTLCache(size=20, ttl=60)
        self.service = SearchService(self.config, self.cache)

    def test_empty_query_raises(self):
        with self.assertRaises(ApiError):
            self.service.search("   ")

    def test_deduplicates_caches_and_applies_site_filter(self):
        sample = [
            {"title": "One", "url": "https://www.example.com/a", "snippet": "alpha"},
            {"title": "Dup", "url": "https://www.example.com/a", "snippet": "alpha"},
            {"title": "Two", "url": "https://news.example.org/b", "snippet": "beta"},
        ]
        with patch.object(self.service, "_ddgs_search", return_value=sample) as mock_ddgs:
            first = self.service.search("offshore trust", max_results=5, sites=["example.com", "example.org"])
            second = self.service.search("offshore trust", max_results=5, sites=["example.com", "example.org"])
        self.assertEqual(mock_ddgs.call_count, 1)
        self.assertEqual(first["engine"], "ddgs")
        self.assertIn("site:example.com OR site:example.org", first["query"])
        self.assertEqual(len(first["results"]), 2)
        self.assertEqual(first["results"][0]["site"], "example.com")
        self.assertEqual(first, second)

    def test_falls_back_to_ddg_html(self):
        fallback = [{"title": "Fallback", "url": "https://example.net/doc", "snippet": "summary"}]
        with (
            patch.object(self.service, "_ddgs_search", side_effect=RuntimeError("rate limited")),
            patch.object(self.service, "_ddg_html_search", return_value=fallback),
        ):
            result = self.service.search("tribunal report")
        self.assertEqual(result["engine"], "duckduckgo-html")
        self.assertEqual(len(result["results"]), 1)

    def test_all_engines_failing_raises_502(self):
        with (
            patch.object(self.service, "_ddgs_search", side_effect=RuntimeError("boom")),
            patch.object(self.service, "_ddg_html_search", side_effect=RuntimeError("blocked")),
        ):
            with self.assertRaises(ApiError) as ctx:
                self.service.search("tribunal report")
        self.assertEqual(ctx.exception.status, 502)


if __name__ == "__main__":
    unittest.main()
