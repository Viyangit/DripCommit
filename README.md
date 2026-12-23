# DripCommit

Split a finished project into verified commits and publish them on a schedule — with **real push timestamps** (never backdated).

Packages: `@dripcommit/core`, `@dripcommit/cli`, `@dripcommit/adapters`, `@dripcommit/mcp-server`.

## 60-second quick start

```bash
pnpm install
pnpm --filter @dripcommit/core build
pnpm --filter @dripcommit/cli build

cd /path/to/your/git/repo
pnpm --filter @dripcommit/cli exec dripcommit init
pnpm --filter @dripcommit/cli exec dripcommit plan
# review .drip/plan.json
pnpm --filter @dripcommit/cli exec dripcommit approve
pnpm --filter @dripcommit/cli exec dripcommit schedule --cron "0 9 * * 1-5" --timezone UTC
pnpm --filter @dripcommit/cli exec dripcommit status
```

Optional: `dripcommit validate` runs each commit’s cumulative verification command.  
`dripcommit run` publishes **at most one** pending commit (GitHub Action entrypoint).  
`dripcommit flush --yes` publishes remaining commits (explicit only).

## How scheduling works

1. `schedule` writes the plan to `scheduled` and emits `.github/workflows/drip.yml`.
2. GitHub Actions cron (UTC) starts the workflow; optional window/jitter is enforced **inside** the job.
3. The job runs `dripcommit run`, which takes a per-repo lock, verifies the next commit, and pushes **one** commit with a `Drip-Id: <planId>:<index>` trailer.
4. Idempotency: if that trailer already exists on the remote, the run marks the plan forward without pushing again.

Honest timestamps: commits use the system clock at push time. DripCommit never sets `GIT_AUTHOR_DATE` / `GIT_COMMITTER_DATE` or `--date`.

## Architecture

```mermaid
flowchart TB
  subgraph interface [Interface]
    CLI[CLI]
    MCP[MCP server]
    GHA[GitHub Action drip.yml]
  end
  subgraph application [Application]
    Planner[Planner]
    Validator[Validator]
    Publisher[Publisher]
    FSM[Plan state machine use cases]
  end
  subgraph domain [Domain]
    Plan[Plan CommitGroup Schedule]
  end
  subgraph infra [Adapters]
    Git[execa Git]
    GH[Octokit GitHub]
    LLM[HTTP LLM]
    Redis[Redis lock and rate limit]
  end
  CLI --> FSM
  MCP --> FSM
  GHA --> CLI
  FSM --> Publisher
  FSM --> Planner
  FSM --> Validator
  Publisher --> Git
  Planner --> LLM
  GH --> Redis
```

Domain code has no I/O, clock, or network. External calls go through adapters with timeout, retry+jitter, and circuit breakers where implemented.

## Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| `lock held` / `LockHeldError` | Another run holds the repo lock | Wait for TTL or stop the other process |
| `LockUnavailableError` | Redis (or lock backend) down | Restore Redis; lock fails closed |
| `lost lock ownership` / fencing | TTL expired mid-run without successful renew | Increase `lockTtlMs` or fix heartbeat/renew path |
| `non-fast-forward` / `NonFastForwardError` | Remote moved ahead | Fetch/rebase or resolve remote; do not force-push blindly |
| Validate fails with forward deps | Commit N imports a file from a later commit | Reorder plan (`edit_plan` / edit `plan.json`) |
| Schedule workflow missing | `schedule` not run or dry-run | Re-run `dripcommit schedule` (use `--force` if overwriting) |
| Action runs but publishes nothing | Plan paused/completed, or outside window | `dripcommit status`; resume if paused |

## Docs

- [Infrastructure resilience](docs/infra-resilience.md) — failure modes and test names
- [MCP server](docs/mcp.md) — tool list and Cursor config
- [Scheduling (ADR)](docs/adr/001-github-actions-scheduling.md)
- [Plan state storage (ADR)](docs/adr/002-plan-state-on-branch.md)
- [Idempotency via trailers (ADR)](docs/adr/003-idempotency-via-trailers.md)

## Development

```bash
pnpm test
# Redis Testcontainers (requires Docker; fails hard if missing):
pnpm exec vitest run packages/adapters/src/redis/redis.testcontainers.test.ts --testTimeout=120000
```

## What is not implemented yet

- Hosted multi-tenant API/dashboard
- Automatic secret scanning beyond planner path/content filters (CLI publisher scanner is still a no-op)
- Window-mode cron is an approximation; real window/jitter gating is in the Action template
