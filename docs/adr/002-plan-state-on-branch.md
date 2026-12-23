# ADR 002: Plan state on the working branch

## Status

Accepted

## Context

The publisher and CLI need a durable plan (`status`, `nextIndex`, schedule, commit groups) that survives machine restarts and Action runners.

## Decision

Store plan state as `.drip/plan.json` (Zod-validated) in the repository working tree / branch used for dripping. CLI and MCP load/save through a `StatePort`. The Action checks out that branch, runs one publish step, and persists plan updates on the same branch (alongside any drip-state helpers the workflow template uses).

## Consequences

- Plan edits are reviewable in git; no external database for local mode.
- Concurrent editors can conflict; per-repo lock + fencing reduces overlapping publishes.
- Plan commits are separate from drip content commits; users should treat `.drip/` as tool state, not product source.
- Hosted mode may later mirror this schema in a database without changing domain types.
