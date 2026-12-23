from __future__ import annotations

import unittest

from backend.text_utils import clamp_int, clean, is_http_url, sanitize_domains, site_of


class TestTextUtils(unittest.TestCase):
    def test_clean_normalizes_whitespace_and_truncates(self):
        self.assertEqual(clean("  hello\n\t world  "), "hello world")
        self.assertEqual(clean("abcdef", limit=3), "abc")
        self.assertEqual(clean(None), "")

    def test_site_of_strips_www(self):
        self.assertEqual(site_of("https://www.example.org/path?a=1"), "example.org")
        self.assertEqual(site_of("https://news.example.org/story"), "news.example.org")
        self.assertEqual(site_of("not-a-url"), "")

    def test_clamp_int(self):
        self.assertEqual(clamp_int("15", 8, 1, 20), 15)
        self.assertEqual(clamp_int(100, 8, 1, 20), 20)
        self.assertEqual(clamp_int(-3, 8, 1, 20), 1)
        self.assertEqual(clamp_int("bad", 8, 1, 20), 8)
        self.assertEqual(clamp_int(None, 8, 1, 20), 8)

    def test_sanitize_domains(self):
        raw = [
            "https://Example.com/news",
            "http://example.com/",
            "reuters.com/world?x=1",
            "",
            123,
            "a.com",
            "b.com",
            "c.com",
            "d.com",
            "e.com",
        ]
        result = sanitize_domains(raw, limit=4)
        self.assertEqual(result, ["example.com", "reuters.com", "a.com", "b.com"])

    def test_is_http_url(self):
        self.assertTrue(is_http_url("https://example.com"))
        self.assertTrue(is_http_url("http://localhost:8080/api"))
        self.assertFalse(is_http_url("ftp://example.com"))
        self.assertFalse(is_http_url("javascript:alert(1)"))
        self.assertFalse(is_http_url(""))


if __name__ == "__main__":
    unittest.main()
