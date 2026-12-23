# Infrastructure resilience

Adapters under `@dripcommit/adapters` wrap external I/O with timeout-aware retry (exponential backoff + jitter), circuit breakers, Octokit throttling, and Redis-backed hosted controls.

Every behavioural claim below links to a concrete test name.

## Failure modes

| Failure mode | Behaviour | Test name |
|---|---|---|
| GitHub 429 + Retry-After | Throttle/backoff waits, retries, then succeeds | `honours Retry-After on 429` |
| GitHub secondary rate limit | Octokit `onSecondaryRateLimit` retries then succeeds | `retries secondary rate limit` |
| GitHub repeated 5xx | Circuit opens; subsequent calls fast-fail with `CircuitOpenError` | `opens circuit after consecutive failures` |
| GitHub 401 | Fails immediately; circuit stays closed | `401 does not open the circuit` |
| LLM 429 | Honours `Retry-After`, retries, succeeds | `honours 429 Retry-After` |
| LLM timeout on write | No blind retry; timeouts count toward circuit | `does not blindly retry timed-out writes; timeouts open the circuit` |
| Independent breakers | GitHub open does not open LLM breaker | `GitHub and LLM breakers are independent` |
| Huge Retry-After | Fails with `RetryAfterTooLargeError` | `huge Retry-After fails with RetryAfterTooLargeError` |
| Permission 403 / 401 / 404 | Never count toward circuit | `401 permission-403 and 404 never count toward the circuit breaker` |
| Rate-limit 403 | Counts toward circuit | `403 rate-limit signals count toward the circuit` |
| Circuit half-open recovery | After cooldown, success closes circuit | `opens after failureThreshold and recovers in half-open` |
| Token bucket burst | 20 allowed, 21st denied with `retryAfterMs` | `enforces burst 20` |
| Token refill | Time advance restores tokens | `refills after time advances` |
| Token bucket key TTL | Bucket keys expire (PX ≥ 120s) | `sets a TTL on bucket keys` |
| Per-user isolation | Exhausting Alice does not affect Bob | `isolates buckets per user` |
| Denial retry-after | Denied take includes `retryAfterMs` | `includes retry-after in the denial result` |
| Parallel burst (real Redis) | 50 parallel → exactly 20 allowed | `token bucket Lua allows exactly 20 of 50 parallel requests` |
| Lock contention | Second acquire throws `LockHeldError` | `rejects contended acquire` / `lock contention still throws LockHeldError` |
| Expired lock | Acquire succeeds after TTL | `allows acquire after lock expires` |
| Unsafe release | Wrong token → `LockReleaseError`; lock remains held | `safe release rejects wrong token` |
| Safe release (real Redis) | Atomic Lua compare-and-del | `safe release Lua is atomic and rejects wrong token` |
| Redis down (lock) | Acquire fails closed (`LockUnavailableError`) | `lock acquire fails closed with LockUnavailableError when Redis is down` |
| Redis down (limiter) | Take fails closed (`RateLimitUnavailableError`) | `token bucket fails closed when Redis is down` |
| Publisher lock unavailable | Surfaces `LockUnavailableError` | `surfaces LockUnavailableError when the lock backend is down` |
| Lock fencing mid-run | Expired lock blocks push; second publisher can proceed | `expired lock mid-run cannot overlap: fencing blocks push and second publisher may acquire` |
| Lock heartbeat | Renew every TTL/3 while held | `heartbeat: verify longer than TTL never allows a second publisher mid-run` |
| File lock atomicity | O_EXCL; only one concurrent winner | `concurrent acquire: only one winner` |
| Timed-out push | Probe remote `Drip-Id` once after retries | `after timed-out push, probes remote Drip-Id once after retries then succeeds` |
| Transient push | `withExponentialBackoff` then succeeds | `retries transient push failures with withExponentialBackoff then succeeds` |
| Non-fast-forward | `NonFastForwardError` extends `PushRejectedError`; no markDone | `push rejected (non-fast-forward) — no markDone; error surfaces; lock released` / `NonFastForwardError is a PushRejectedError` |
| Secret redaction | Tokens/auth never appear in error messages | `tokens and auth headers never appear in errors or logs` |

## Defaults

- API rate limit: **60 requests/minute/user**, burst **20** (`createRedisTokenBucket`) — covered by `enforces burst 20`
- Repo lock: `SET drip:lock:{repoId} NX PX` + Lua renew/release (`createRedisRepoLock`) — covered by `renew extends TTL while held and fails after expiry` and `safe release rejects wrong token`
- Circuit breaker: 5 failures → open, 30s cooldown — covered by `opens after failureThreshold and recovers in half-open`
- Max total wait for Retry-After: 60s default — covered by `huge Retry-After fails with RetryAfterTooLargeError`
