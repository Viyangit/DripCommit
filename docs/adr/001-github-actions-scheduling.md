# ADR 001: GitHub Actions for scheduling

## Status

Accepted

## Context

DripCommit needs a reliable way to publish one verified commit on a recurring schedule without running a always-on daemon for the local/CLI product.

## Decision

Use a generated `.github/workflows/drip.yml` driven by GitHub Actions `schedule` (UTC cron) plus `workflow_dispatch`. Window/jitter gating and “push at most one commit” live in the job (`dripcommit run`), not in a hosted queue. Workflow `concurrency` serializes runs per repo. When the plan completes, the workflow disables itself.

## Consequences

- No backdating: push time is whatever the runner clock is when `git push` succeeds.
- Cron is the trigger; fine-grained windows are approximated by cron plus in-job checks.
- Users must commit the workflow file and enable Actions; local `schedule` alone does not drip without CI.
- Hosted multi-tenant scheduling remains out of scope for this ADR.
