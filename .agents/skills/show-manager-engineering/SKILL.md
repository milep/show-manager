---
name: show-manager-engineering
description: Apply Show Manager's TypeScript contracts, state/device ownership and focused testing principles when implementing or reviewing non-trivial code. Use alongside software-engineering. Not needed for documentation-only or trivial edits.
---

# Show Manager engineering

Adapted from Workbench's engineering and focused-validation guidance for this
household application, not Workbench's own Durable implementation.

Read the advertised global `software-engineering` skill first, then follow
[AGENTS.md](../../../AGENTS.md). Report a missing skill rather than guessing its
path. These principles add project contracts, not a new process or review stage.

## Contracts and ownership

- Validate external TypeScript input as `unknown`; use shared zod schemas and
  discriminated unions for exclusive states. Reuse existing types. Avoid unjustified
  `any`, unchecked casts and non-null assertions; make required invariants clear.
- Keep persisted files/SQLite authoritative for saved state; browser state is derived.
  Preserve saved media, queue order, playback intent and persisted pause. Keep network
  waits outside transactions and do not introduce a second state/recovery owner.
- Keep the existing route-to-service flow. Extract only real duplication; no plugin
  systems, generic workflow engines or compatibility layers for old internal APIs.
- Give mutable state, filesystem replacements, timers, subprocesses and SSH/ADB readers
  one owner. Close/cancel owned live resources on success, failure, shutdown or replacement.
- Read-only polling/reconnection must not replay a mutation or restart playback. Make uncertain
  writes visible; Stop and disconnect are not rollback.
- Tailnet trust is not per-user authentication. Preserve public QR-session versus
  trusted-admin boundaries. Path checks and worktrees are not shell sandboxes.
- Keep Android/WebView capabilities exact-origin and main-frame scoped. Keep frame
  CSS/JavaScript compatible with Chromium106, separate from management styling.
- Never put credentials, QR/session tokens or private payloads in logs/review packets.
  Live device/provider operations need the task-specific approval in root guidance.

## Focused validation

- Before executing tests or investigating their output, read
  [show-manager-testing](../show-manager-testing/SKILL.md) for the agent runner,
  diagnostic inspection and exact-owned artifact cleanup procedure.
- Prefer Vitest/Supertest request/controller tests for API guards, validation and
  observable state changes; use service/unit tests for core logic. Use temporary
  data roots/SQLite and synthetic providers, not household state or playback.
- Keep fixtures minimal and test meaningful failures. Confirmed reproducible bugs
  get a focused regression when in scope. Avoid exact styling, retired-UI absence
  assertions and broad new test frameworks for a small feature.
- Upload/picker changes normally need request/service coverage and one isolated
  real-browser smoke check, not a permanent browser suite or new fake-DOM framework.
  Use the advertised `web-interaction` skill for one-off UI checks.
- Permanent browser tooling needs a concrete crucial workflow and explicit need.
  Desktop browser checks do not prove P200/WebView106 behavior; distinguish synthetic,
  browser and explicitly authorized physical acceptance.
- Inspect test setup before execution: `test/youtube-titles.test.ts` currently compiles
  server code into root `dist/`, which the live service uses. Run that test/full suite
  in an isolated source checkout rather than overwriting the household runtime.
- Run the existing focused checks; use broader tests/builds for cross-cutting,
  authentication, storage or ownership changes. Do not repeat equivalent checks for
  unchanged source/artifacts or turn a temporary feature into a recovery platform.
- Each check owns process/socket/timer/database/profile cleanup in teardown or
  `finally`. Inspect cleanup after interruption; delete only its own temporary data.
  Report missing coverage and cleanup failures, never count skipped checks as passed.
- Follow root's risk-based independent-review policy. Model comparisons are not
  review, and a review failure does not make consequential code exempt.
