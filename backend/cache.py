from __future__ import annotations

import threading
import time
from collections import OrderedDict, deque
from typing import Any


class TTLCache:
    def __init__(self, size: int = 400, ttl: int = 3600):
        self.size = size
        self.ttl = ttl
        self._items: OrderedDict[str, tuple[float, Any]] = OrderedDict()
        self._lock = threading.Lock()
        self._hits = 0
        self._misses = 0

    def get(self, key: str) -> Any:
        with self._lock:
            entry = self._items.get(key)
            if not entry or time.time() - entry[0] > self.ttl:
                self._items.pop(key, None)
                self._misses += 1
                return None
            self._items.move_to_end(key)
            self._hits += 1
            return entry[1]

    def put(self, key: str, value: Any) -> None:
        with self._lock:
            self._items[key] = (time.time(), value)
            self._items.move_to_end(key)
            while len(self._items) > self.size:
                self._items.popitem(last=False)

    def clear(self) -> int:
        with self._lock:
            count = len(self._items)
            self._items.clear()
            self._hits = 0
            self._misses = 0
            return count

    def stats(self) -> dict[str, int]:
        now = time.time()
        with self._lock:
            expired = [k for k, (ts, _) in self._items.items() if now - ts > self.ttl]
            for key in expired:
                self._items.pop(key, None)
            return {
                "entries": len(self._items),
                "capacity": self.size,
                "ttl_seconds": self.ttl,
                "hits": self._hits,
                "misses": self._misses,
            }


class RateLimiter:
    def __init__(self, requests_per_minute: int = 0):
        self.limit = requests_per_minute
        self.window = 60.0
        self._buckets: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def check(self, client_key: str) -> tuple[bool, int]:
        if self.limit <= 0:
            return True, 0
        now = time.time()
        cutoff = now - self.window
        with self._lock:
            bucket = self._buckets.get(client_key)
            if bucket is None:
                bucket = deque()
                self._buckets[client_key] = bucket
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= self.limit:
                retry_after = max(1, int(self.window - (now - bucket[0])) + 1)
                return False, retry_after
            bucket.append(now)
            if len(self._buckets) > 2048:
                stale = [k for k, q in self._buckets.items() if not q or q[-1] <= cutoff]
                for key in stale:
                    self._buckets.pop(key, None)
            return True, 0

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()
