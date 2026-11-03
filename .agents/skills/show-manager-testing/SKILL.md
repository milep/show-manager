---
name: show-manager-testing
description: Run, interpret, or debug Show Manager tests and diagnostic artifacts. Read before executing tests, rerunning failures, investigating logs, or changing test reporting. Covers native selectors, JSONL results, private artifacts, attribution limits, isolation, cancellation and exact-owned cleanup. Agent-only guidance.
---

# Show Manager testing and diagnostics

Agent-only procedure. Follow [AGENTS.md](../../../AGENTS.md) for permissions,
isolation and review; this skill does not authorize live operations or installs.

Run the existing command through the pinned runtime:

```sh
./scripts/with-node.sh npm --silent test
./scripts/with-node.sh npm --silent test -- test/youtube-link.test.ts
./scripts/with-node.sh npm --silent test -- test/youtube-link.test.ts -t 'normalizes'
```

Native Vitest file/name/line selectors and worker/time-limit options still work.
Do not select a different reporter or watch mode for agent validation. Direct
Vitest invocation bypasses the launcher guarantees. The separate Node admission,
Python and Android tests keep their existing commands/reporting; no CI workflow
is configured in this repository.

Stdout is two JSONL lifecycle records: `start` (before spawning Vitest) and
`complete` (after child close), with run ID, status, exit code, duration,
counts and the absolute artifact directory. npm's command banner is omitted
with `--silent`. At most three failure examples appear, with bounded
file/name/message previews; full details are always in the files.

Each invocation creates a private 0700 `.test-runs/run-*` directory with 0600
files, ignored by Git. Files remain after exit/interruption; for containers,
keep the checkout/artifact directory on a persistent mounted volume. They can
contain sensitive fixture output: do not upload or commit them.

- `lifecycle.jsonl`: the same start/completion records.
- `application.jsonl`: complete Vitest console stdout/stderr messages.
- `outcomes.jsonl`: detailed test results (including assertion values, stacks,
  causes and diagnostics), suite/module errors and final unhandled errors.
- `runner.stdout`, `runner.stderr`: raw startup/infrastructure output, including
  failures before the reporter loads. Direct descriptor writes/native-child output
  that bypass Vitest console capture can also appear here, unattributed; these
  files are not assumed to be pure application logs.
- `infrastructure.jsonl`: Vitest logger errors, including close/global-teardown
  failures that Vitest 4 can otherwise log without a nonzero exit.
- `reporter-end.json`: completion from the supported reporter hook.
- `close-reached.json`: Vitest's public `close()` promise settled after all close work.
- `incomplete.jsonl`: infrastructure errors, unsettled close work or Vitest teardown timeout.
- `worker-*.json`: worker/source mapping from the setup suite hook.

Console messages carry the framework-provided task ID, source file, test name
only for a test-scoped task, stream, timestamp and receipt sequence. Worker IDs
come from Vitest's public worker environment and a per-file mapping. Early
collection/unknown logs may have null attribution. Alternate configs without the
setup hook also have no worker mapping. Concurrent/detached async activity can
inherit Vitest's ambient task identity: it is not proof the test caused the log.
No log is assigned to the most recently reported test. Vitest may batch console
calls; receipt order is preserved, not a total chronological order across workers
or streams. Console's own object formatting happens before capture; the reporter
does not truncate captured content.

Passed requires child exit zero, a valid reporter completion, at least one passed
test, a close-phase marker and no incomplete marker. Failed tests, hook errors and unhandled errors
fail. Skipped and TODO counts remain separate. No files, name selections running
no tests and all-skipped runs cannot validate successfully. Missing/malformed
completion, reporter/startup errors, crashes, interruption and teardown timeout
are non-success; counts can be null if collection/completion was unavailable.
A hard kill may leave only `start`: absence of `complete` means incomplete,
never success. A tool timeout is an outer interruption, not a test assertion.

The reporter keeps its referenced close watchdog active until Vitest's full close
promise settles, preventing unresolved teardown or close callbacks from silently
exiting successfully.
The launcher preserves Vitest's isolation, default parallel fork workers and
test/hook/teardown limits. It forwards cancellation to a task-owned process group,
allows 15 seconds before forced termination and waits for child close. Non-passed
completion also kills any surviving task-group descendants; this is
not an independent service. Give an outer tool timeout enough time for the
selected check **plus cleanup**. Test-owned resources still need their own
teardown. Full suites must run in an isolated source checkout because
`test/youtube-titles.test.ts` compiles into `dist/`. No service, production logger
or household database is changed by this reporting layer.

## Inspect without flooding context

Use the exact directory from `start`, not a guessed latest run:

```sh
run='/absolute/path/from/start'
jq -c 'select(.kind == "test" and .result.state == "failed") | {id,file,test}' "$run/outcomes.jsonl"
jq -c 'select(.stream == "stderr") | {sequence,file,worker,test,preview:(.content[:240])}' "$run/application.jsonl"
# Select one identified message/error and inspect a bounded slice:
jq -r 'select(.sequence == 4) | .content' "$run/application.jsonl" | cut -c1-1000
jq -r 'select(.kind == "test" and .id == "EXACT_ID") | .result.errors' "$run/outcomes.jsonl" > "$run/selected-error.json"
```

Read the selected file with line/byte limits, continuing only where needed; do
not dump whole logs into model context. These examples truncate inspection only,
not stored diagnostics.

After diagnosis, remove **only the exact owned run directory**:
`rm -r -- "$run"`. Never glob/delete the parent or another run. There is no
automatic pruning/history collector: agents must clean their completed runs,
and retain only artifacts still needed for active diagnosis.
