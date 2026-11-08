---
name: show-manager-testing
description: Run, interpret, or debug Show Manager tests using built-in output and native selectors. Covers isolation, cleanup and incomplete validation. Agent-only guidance.
---

# Show Manager testing

Agent-only guidance. Follow AGENTS.md for permissions and review; this skill
does not authorize installs, live providers or device operations.

Use the pinned runtime and Vitest's default readable reporter:

```sh
./scripts/with-node.sh npm test
./scripts/with-node.sh npm test -- test/youtube-link.test.ts
./scripts/with-node.sh npm test -- test/youtube-link.test.ts -t 'normalizes'
```

- Prefer focused native file/name/line selectors. Keep default file workers and
  isolation; do not blindly add `.concurrent` or serialize the suite.
- Node admission tests are separate: `./scripts/with-node.sh npm run test:node`.
  Python and Android tests retain their own commands.
- Check the completed built-in summary and exit code. Report counts, duration
  and relevant failures; empty or all-skipped selections do not validate behavior.
  Known cleanup errors, timeouts, cancellation and interrupted/unfinished output
  are not success, even when the native framework exits 0. Native Vitest can
  exit 0 despite global teardown/close errors or unresolved cleanup promises.
- For long output, capture a log in a private task-owned temporary location and
  inspect bounded failure sections. Use a built-in JSON reporter/output file
  only when useful, optionally alongside the default reporter. Logs/results can
  contain sensitive fixture output; do not commit or upload them. Retain needed
  diagnostics, then remove only the exact owned files/directories.
- Run `test/youtube-titles.test.ts` and full suites in an isolated source
  checkout: that test rebuilds root `dist/`, which the household service uses.
  Worktrees do not isolate ports, data or devices.
- Use synthetic providers and separate temporary data roots/SQLite fixtures,
  never credentials, live providers, household state or playback.
- Prefer local fakes to shared global fake timers/mocks. Restore global patches
  and real timers in teardown; avoid cross-test mutable mock state.
- Close databases, timers, children, sockets and browser contexts in teardown
  or `finally` before removing their temporary data. Allow tool time for checks
  plus cleanup; inspect owned resources after interruptions and report any
  cleanup failure rather than treating deletion as resource shutdown.
