# ADR 004: Rule-based planner, no LLM

## Status

Accepted. Supersedes the "LLM planner behind interface + heuristic fallback" step in the PRD build order.

## Context

The PRD planned an LLM to split a finished project into commit groups, with a heuristic fallback. In practice the CLI and the GitHub Action only ever used the heuristic, and the LLM path added an API key, network calls, prompt-injection surface, and non-deterministic plans for no visible benefit.

## Decision

Planning is done only by the rule-based planner in `packages/core/src/application/planner/heuristicPlanner.ts`. The LLM planner, its prompt builder, the fake LLM, the `LlmPort`, and the HTTP LLM adapter are removed. A plan's `source` is always `"heuristic"`.

The planner still sits behind `PlannerPort`, so a different planner can be added later without touching the CLI, MCP server, or publisher.

## Consequences

- Plans are deterministic: the same files always produce the same commit groups.
- No API keys, network access, or token costs are needed to plan.
- No file content leaves the machine during planning, which removes the "never send secrets to the LLM" risk entirely. Secret-matching files are still excluded from the inventory.
- Commit grouping and messages are only as good as the rules, so improving them means changing `heuristicPlanner.ts` and its tests.
- `PRD.md` still describes the LLM planner; this ADR is the record that it was dropped.
