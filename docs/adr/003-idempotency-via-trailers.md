# ADR 003: Idempotency via Drip-Id trailers

## Status

Accepted

## Context

A scheduled run can crash after `git push` but before marking the plan done, or a push can time out after the remote already accepted the commit. Blind retries would duplicate commits.

## Decision

Every drip commit includes a trailer `Drip-Id: <planId>:<commitIndex>`. Before creating a new commit, the publisher probes the remote for that trailer. After push retries are exhausted, it probes once more: if the trailer is already on the remote, the run treats the push as successful and advances plan state. Default scheduled runs still push at most one logical commit per invocation.

## Consequences

- Recovery is safe across Action retries without force-push or rewriting history.
- Trailers must stay unique per plan index; rewriting plan ids mid-flight is unsupported.
- Remote history queries (`git log` / trailer search) become part of the critical path and must fail closed if probe errors.
- Non-fast-forward rejects remain non-retryable and do not mark the commit done.
