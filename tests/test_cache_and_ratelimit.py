from __future__ import annotations

import time
import unittest

from backend.cache import RateLimiter, TTLCache


class TestTTLCache(unittest.TestCase):
    def test_put_get_and_stats(self):
        cache = TTLCache(size=2, ttl=60)
        self.assertIsNone(cache.get("missing"))
        cache.put("a", 1)
        cache.put("b", 2)
        self.assertEqual(cache.get("a"), 1)
        stats = cache.stats()
        self.assertEqual(stats["entries"], 2)
        self.assertEqual(stats["hits"], 1)
        self.assertEqual(stats["misses"], 1)

    def test_lru_eviction(self):
        cache = TTLCache(size=2, ttl=60)
        cache.put("a", 1)
        cache.put("b", 2)
        cache.get("a")
        cache.put("c", 3)
        self.assertEqual(cache.get("a"), 1)
        self.assertIsNone(cache.get("b"))
        self.assertEqual(cache.get("c"), 3)

    def test_expiry_and_clear(self):
        cache = TTLCache(size=5, ttl=0.05)
        cache.put("temp", "value")
        time.sleep(0.08)
        self.assertIsNone(cache.get("temp"))
        cache.put("x", 1)
        cache.put("y", 2)
        self.assertEqual(cache.clear(), 2)
        self.assertEqual(cache.stats()["entries"], 0)


class TestRateLimiter(unittest.TestCase):
    def test_unlimited_allows_all(self):
        limiter = RateLimiter(requests_per_minute=0)
        for _ in range(50):
            allowed, retry_after = limiter.check("127.0.0.1")
            self.assertTrue(allowed)
            self.assertEqual(retry_after, 0)

    def test_enforces_limit_and_reset(self):
        limiter = RateLimiter(requests_per_minute=2)
        self.assertEqual(limiter.check("client-1"), (True, 0))
        self.assertEqual(limiter.check("client-1"), (True, 0))
        allowed, retry_after = limiter.check("client-1")
        self.assertFalse(allowed)
        self.assertGreaterEqual(retry_after, 1)
        self.assertEqual(limiter.check("client-2"), (True, 0))
        limiter.reset()
        self.assertEqual(limiter.check("client-1"), (True, 0))


if __name__ == "__main__":
    unittest.main()
