"""
Lightweight thread-safe in-memory sliding-window rate limiter.
Protects authentication, AI endpoints, uploads, and WebSocket message rates
against brute force, abuse, and accidental quota exhaustion.

For multi-instance horizontal deployments, replace or back this with Redis.
"""

from __future__ import annotations

import threading
import time
from collections import deque
from dataclasses import dataclass


@dataclass(frozen=True)
class RateLimitDecision:
    allowed: bool
    retry_after_seconds: int = 0


class SlidingWindowRateLimiter:
    def __init__(self, max_tracked_keys: int = 10_000):
        self._lock = threading.Lock()
        self._buckets: dict[str, deque[float]] = {}
        self._max_tracked_keys = max_tracked_keys
        self._last_prune = time.monotonic()

    def check(self, key: str, limit: int, window_seconds: int) -> RateLimitDecision:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            if len(self._buckets) > self._max_tracked_keys or (now - self._last_prune) > 300:
                self._prune(now)

            bucket = self._buckets.get(key)
            if bucket is None:
                bucket = deque()
                self._buckets[key] = bucket

            while bucket and bucket[0] <= cutoff:
                bucket.popleft()

            if len(bucket) >= limit:
                retry_after = max(1, int(window_seconds - (now - bucket[0])) + 1)
                return RateLimitDecision(allowed=False, retry_after_seconds=retry_after)

            bucket.append(now)
            return RateLimitDecision(allowed=True)

    def _prune(self, now: float) -> None:
        self._last_prune = now
        stale_cutoff = now - 3600
        stale_keys = [
            k for k, dq in self._buckets.items() if not dq or dq[-1] <= stale_cutoff
        ]
        for k in stale_keys:
            del self._buckets[k]
        # Hard cap to avoid unbounded memory growth under randomized-key floods.
        if len(self._buckets) > self._max_tracked_keys:
            overflow = len(self._buckets) - self._max_tracked_keys
            for k in list(self._buckets.keys())[:overflow]:
                del self._buckets[k]


rate_limiter = SlidingWindowRateLimiter()
