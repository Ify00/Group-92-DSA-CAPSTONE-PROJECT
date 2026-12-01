// Build 9: fixed-window IP rate limiter for sensitive endpoints (login, check-in).
// Uses a controllable clock so tests can verify window resets deterministically.

import { DomainError } from '../domain/errors.js';
import { systemClock } from './clock.js';

export const DEFAULT_MAX_REQUESTS = 30;
export const DEFAULT_WINDOW_MS = 60 * 1000;

export function clientIp(request) {
  return request?.socket?.remoteAddress || 'unknown';
}

export function createRateLimiter({
  maxRequests = DEFAULT_MAX_REQUESTS,
  windowMs = DEFAULT_WINDOW_MS,
  clock = systemClock,
} = {}) {
  const buckets = new Map();

  function prune(nowMs) {
    if (buckets.size < 1000) return;
    for (const [key, bucket] of buckets) {
      if (nowMs >= bucket.resetAtMs) buckets.delete(key);
    }
  }

  return {
    check(key) {
      const nowMs = clock.nowMs();
      prune(nowMs);

      let bucket = buckets.get(key);
      if (!bucket || nowMs >= bucket.resetAtMs) {
        bucket = { count: 0, resetAtMs: nowMs + windowMs };
        buckets.set(key, bucket);
      }

      if (bucket.count >= maxRequests) {
        throw new DomainError('RATE_LIMITED', 'Too many requests. Please try again later.');
      }
      bucket.count += 1;
    },

    reset() {
      buckets.clear();
    },
  };
}
