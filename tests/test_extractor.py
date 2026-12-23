from __future__ import annotations

import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from backend.cache import TTLCache
from backend.config import Config
from backend.errors import ApiError
from backend.extractor import PageReader, extract_html_text


class TestExtractor(unittest.TestCase):
    def setUp(self):
        self.config = Config.from_env()
        self.cache = TTLCache(size=20, ttl=60)
        self.pool = ThreadPoolExecutor(max_workers=2)
        self.reader = PageReader(self.config, self.cache, self.pool)

    def tearDown(self):
        self.pool.shutdown(wait=True)

    def test_extract_html_text_fallback(self):
        body_text = "Investigative report details financial transfers across multiple jurisdictions. " * 6
        html = f"<html><head><title>Report Title</title></head><body><script>ignore()</script><p>{body_text}</p></body></html>"
        with patch("backend.extractor.trafilatura", None):
            meta, text = extract_html_text(html, "https://example.com/report")
        self.assertEqual(meta["title"], "Report Title")
        self.assertIn("financial transfers", text)
        self.assertNotIn("ignore()", text)

    def test_read_one_uses_wayback_fallback_and_caches(self):
        archived_payload = {
            "title": "Archived Story",
            "text": "Archived investigative reporting text with sufficient length to pass the readability threshold. " * 4,
            "kind": "html",
        }
        with (
            patch.object(
                self.reader,
                "_attempt_fetch",
                side_effect=[ApiError("HTTP 403"), archived_payload],
            ) as mock_fetch,
            patch("backend.extractor.find_wayback_snapshot", return_value="https://web.archive.org/web/2026id_/https://example.com/story"),
        ):
            first = self.reader.read_one("https://example.com/story", max_chars=2000, archive=True)
            second = self.reader.read_one("https://example.com/story", max_chars=2000, archive=True)
        self.assertTrue(first["ok"])
        self.assertEqual(first["via"], "web.archive.org")
        self.assertEqual(first["title"], "Archived Story")
        self.assertEqual(mock_fetch.call_count, 2)
        self.assertEqual(first, second)


if __name__ == "__main__":
    unittest.main()
