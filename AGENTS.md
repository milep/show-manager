# AGENTS.md

## Purpose
- Personal hobby project for controlling the `raspberrypi` display show.
- React + Vite frontend.
- Node.js + TypeScript + Express backend.
- Host-run development and deployment on one server.
- Production runtime uses `systemd`.

## Working defaults
- This is a small personal household application, not a platform or high-availability
  product. Prefer useful features and a fast edit/check loop.
- Keep implementations small and direct. Do not add workflow engines, audit systems,
  formal acceptance stages or substantial infrastructure without a concrete need;
  ask before expanding the process.
- Temporary UI/cosmetic limitations can be acceptable. Lost media/state, leaked
  credentials, unexpected playback/device actions and replayed uncertain writes are not.
- Use proportionate checks and keep temporary features temporary. These defaults do
  not bypass required review, data safeguards or live-operation approval.

## Repo-root sessions
- Read `README.md` first, then only the docs relevant to the task.
- The main checkout is `/mnt/HC_Volume_105934557/workspace/projects/show-manager`;
  `/home/devops/workspace/projects/show-manager` resolves to the same directory.
- Prefer repo-relative commands and file references. In an approved task worktree,
  use its selected working directory rather than switching back to the main checkout.
- Inspect Git status before editing and preserve unrelated changes.
- Workbench chats share a checkout unless explicitly isolated. A new chat is not a worktree.
- Prefer sequential edits in the shared checkout. For parallel coding, use Workbench's
  native `workspace` lifecycle; worktrees do not isolate ports, data, devices, or permissions.
- Keep work inside this repo unless a task explicitly spans the Raspberry Pi host or host service setup.

## Engineering
- Before non-trivial coding or review, read the advertised global
  `software-engineering` skill, then the local
  [show-manager-engineering](.agents/skills/show-manager-engineering/SKILL.md) skill.
  Report a missing skill instead of guessing its path.
- Keep changes small and direct. Read the implementation, callers, and relevant tests
  before structural edits; verify external APIs against installed versions.
- Give mutable state, SQLite transactions, timers, subprocesses, and SSH readers one
  clear owner. Close or cancel resources on success, failure, and shutdown.
- Keep network waits outside SQLite transactions. Preserve queue order, saved media,
  playback intent, and persisted pause unless the requested behavior changes them.
- Validate untrusted data at boundaries. Make partial failures and uncertain effects
  visible; do not hide failures behind fallbacks or automatically replay uncertain writes.
- Stop and disconnect are not rollback. Path checks and worktrees are not a shell sandbox.
- Keep docs short and current. Record useful contracts and procedures, not task,
  validation, or deployment histories; Git holds source history.

## Coding Style (For Agents)
- This is an app, not a reusable library.
- Optimize for clear local behavior.
- Do not add library-style extension points.
- Do not add plugin systems.
- Do not add configuration matrices.
- Do not preserve old internal APIs.
- Update callers directly.
- Keep one obvious path.
- Start concrete.
- Extract only after real duplication.
- Prefer plain functions.
- Use classes only when existing service shape fits.
- Keep modules small.
- Keep dependencies minimal.
- Use shadcn/ui for reusable UI primitives; read the project's advertised `shadcn`
  skill for UI work. Do not substitute Workbench's daisyUI stack.
- Avoid framework churn.
- Avoid generic abstractions.
- Avoid speculative helpers.
- Use TypeScript strictness.
- Avoid `any`.
- Use zod schemas at HTTP and shared-data boundaries.
- Comments explain non-obvious reasons.
- Comments should not restate code.

## Architecture Notes
- `web/` contains the Vite React UI.
- `components.json` configures shadcn/ui.
- `server/` contains the Express app.
- `shared/` contains shared zod schemas and types.
- `test/` contains backend-focused Vitest tests.
- `server/src/routes/` owns HTTP route wiring.
- `server/src/services/` owns filesystem, media, auth, bundle, and Raspberry Pi operations.
- Keep browser fetch code in `web/src/lib/api.ts`.
- Keep shared payload shape in `shared/show-schema.ts`.
- Prefer direct route-to-service flow.
- Avoid separate domain layers unless duplication demands them.

## Local Runtime & Commands
- `mise.toml` is the exact Node pin. Run development/test/build npm/node commands
  through `./scripts/with-node.sh npm …` or `./scripts/with-node.sh node …`.
  The wrapper requires the mounted data volume, verifies the installed pin, sets
  the volume npm cache, and forbids runtime installs/PATH fallback. See
  [dependency storage](docs/dependency-storage.md). Runtime/dependency setup still
  needs approval; do not change shared host links or the live service as a workaround.
  Existing privileged maintenance commands and the Android volume-local wrapper
  retain their own permissions and procedures.
- Dependencies: inspect `package.json`, `package-lock.json`, and installed dependencies
  before setup. Obtain approval for the concrete locked dependency set before installing;
  use `npm ci` for that approved set. Do not install merely to read or edit docs.
- Focused tests: `npm test -- test/NAME.test.ts`.
- All tests: `npm test`.
- Type checks: `npm run check` (`check:web` or `check:server` for one side).
- Build: `npm run build` (`build:web` or `build:server` for one side).
- Development: `npm run dev:server` and `npm run dev:web`.
- Built server: `npm start`.
- Server commands run real application code. Do not start them against household
  data or occupied service ports as disposable test fixtures.

## Workbench server lifetimes
- Foreground development/test commands are task-owned; tool cancellation, timeouts
  or Workbench shutdown can stop them.
- A development/manual-testing server intentionally left running needs an authorized
  project-owned manager outside Workbench's systemd control group. `nohup`, `setsid`
  and backgrounding are not independence; never weaken Workbench's KillMode.
- Do not create services, enable boot/restart behavior, or reuse the household
  service/data/ports as a workaround without the applicable approval.
- After startup exits, verify the intended process/manager and ownership, then make
  a fresh bounded read-only request directly to its local endpoint, bypassing proxies.
  Logs, a PID, an open port or workspace port status alone do not prove readiness.
- Temporary test servers/children retain normal cancellation and cleanup.

## Validation and Independent Review
- Select focused checks for the changed behavior. Use the full suite and relevant
  builds for cross-cutting, auth, storage, or process-ownership changes; do not repeat
  equivalent checks merely for reassurance.
- Documentation-only work needs diff review and `git diff --check`, not a build or restart.
- Images/binary artifacts do not require code review; exclude them from source-review
  paths and validate format, size and rendering separately. Unchanged already-reviewed
  packaging/rebuilds and deployment-only tasks do not need another source review.
- Add a focused regression test for a confirmed bug when in scope.
- Use manual validation only when useful and explicitly authorized for live devices;
  distinguish synthetic coverage from actual browser/device acceptance.
- Follow Workbench's shared risk-based review policy: substantive/consequential code
  or configuration needs independent review after checks and before completion, commit
  or deployment. Judge risk/effect, not line count; passing tests/self-review do not replace it.
- Small mechanical low-risk changes clear from the diff and locally checkable have a
  standing exemption. They must not broaden access, weaken auth/trust, risk stored data,
  alter execution ownership or remove a required access/recovery path. Review failure
  alone never makes a change exempt. Inspect the diff and run relevant checks.
- For required reviews, invoke `review_source` with profile `advanced`, a concise
  task/rules/checks brief, exact Git base and all meaningful task-owned source-text paths.
  Omit head for uncommitted edits/new files; do not send an inline patch/transcript.
  Mechanically regenerated artifacts may be excluded only with generation/semantic
  checks and exclusions disclosed; review changed generators/validation logic. Do not
  label authored fixtures, catalogs or lockfiles as generated to avoid coverage.
- Reconcile findings, fix confirmed in-scope bugs with regression coverage, and use
  linked corrected-source reviews under the current tool rules. Verify returned source
  identities/drift and record an honest outcome. After a confirmed failure, inspect it
  and use an allowed explicit linked replacement; never blindly redispatch uncertain work
  or rename tasks to replay it. Incomplete coverage/provider failure is not a code defect.
- Unavailable/incomplete required review leaves acceptance pending; do not substitute
  self-review or tool-less evidence review. `review_evidence` is for self-contained
  non-repository evidence only. Honor explicit user review/budget opt-outs and disclose them.

## Git and Delivery
- The existing branch is `main`, not Workbench's `master`. Do not rename it or change
  remotes, credentials, hooks, or global Git settings as part of routine work.
- Commit completed task-owned changes in small focused commits after relevant checks
  and required review, unless the user asks to leave them uncommitted.
- Inspect the full diff and staged diff. Stage explicit paths or hunks; do not sweep
  unrelated changes into a commit with `git add .`, `git add -A`, or `git commit -am`.
- Never discard, reset, stash, rebase, or overwrite unrelated work automatically.
  In a task worktree, review and commit there, then explicitly `integrate` and `finish`;
  divergence requires reconciliation and renewed review, not a forced reset.
- Keep credentials, local databases, uploads, generated assets, and runtime files out of Git.
- A commit is not deployment. Pushes, service restarts, Pi apply/SSH/ADB operations,
  live application/provider calls, and data maintenance need applicable task-specific
  approval. This does not require separate approval for native review/helper model
  execution already authorized by the task and shared workflow. Workbench's
  self-deployment grant does not authorize Show Manager operations.
- Report changed behavior, checks, review status, commit, and remaining limits briefly.

## Native Helpers and Task Tracking
- Keep scope, architecture, live operations, and final acceptance with the parent agent.
  Helpers are optional, not a routine pre-task audit. Handle ordinary tasks directly;
  delegate only for a concrete benefit, not another supervisor framework or SDK session.
- Use native `delegate` for a bounded foreground question or review. Use `subagent`
  only when independent background work usefully overlaps the parent's work.
- Give helpers a complete assignment: goal, relevant paths/contracts, allowed writes,
  checks, and exclusions. Default to read-only tracing/review; coding requires explicit
  write ownership and a non-overlapping isolated workspace. A conversation alone is not isolation.
- Helper tests use synthetic providers and temporary data; no real credentials,
  application/provider smoke calls, live SQLite, household playback, SSH/ADB,
  installs, or service changes.
- Await native handoffs; do not poll worker transcripts or use Beads as a dispatcher.
  Incorporate required same-task results before final status; unrelated background work
  need not block it. A worker report is evidence, not live authorization or a reason
  to commission another audit.
- Ordinary parent Stop does not stop background workers. Stop/join task-owned workers
  before integration or live activation; worker completion is not acceptance.
- Use Beads for task tracking. See [.beads/README.md](.beads/README.md) for the `sm`
  store, local-only policy and dedicated local backup.
- Run `bd where` and verify this project's store, then `bd prime`,
  `bd ready`, and `bd show ID` before claiming work. Reuse one task for bounded helpers.
  Never inherit Workbench's store or initialize a missing store without approval.
- Project-local Beads/backup policy overrides generic CLI examples; do not enable
  remote sync, hooks, automatic exports or staging without approval.
- Close a task only after parent acceptance and relevant checks; use `bd backup sync`
  after mutation batches when a local backup is configured.

## Manual Pippalot Maintenance
- Never schedule Pippalot synchronization.
- Update Pippalot only when requested.
- Run from the repository root:
  - `sudo node scripts/pippalot-import-new.mjs`
- The script fetches every source-playlist page.
- The script appends only missing video IDs.
- The script never removes cached items.
- The script preserves manual additions.
- The script creates a SQLite backup before writes.
- Report `fetched`, `cachedBefore`, `added`, and `cachedAfter`.
- Run the script twice during validation.
- The second run must report `added: 0`.
- Service restart is unnecessary.

## Testing
- Before running, interpreting or debugging tests, read the project
  [show-manager-testing](.agents/skills/show-manager-testing/SKILL.md) skill.
  This is the canonical agent-only procedure for result records, complete diagnostics,
  attribution limits and artifact cleanup; read it even if absent from the skill catalog.
- Agent Vitest command: `./scripts/with-node.sh npm --silent test -- [native selectors]`.
  Require a successful completion record and exit code; missing completion is incomplete.
  Inspect the exact reported run directory, then remove only that owned run after diagnosis.
- Prefer focused Vitest tests of observable behavior and meaningful failure paths.
- Use separate temporary data roots and SQLite fixtures, never the household store.
- Use synthetic providers; mock network, paid model APIs, Raspberry Pi `ssh`/`scp`,
  ADB, media tools, and device input rather than touching live services or playback.
- Prefer Supertest request/controller coverage for API guards, validation and observable
  state changes; use service/unit tests for core logic.
- Test shared schema changes with route or service coverage.
- Inspect selected test setup for build side effects. `test/youtube-titles.test.ts`
  compiles into root `dist/`; run it/full suites in an isolated source checkout, not
  over the served household runtime. Worktrees still do not isolate ports/data/devices.
- Each check owns cleanup: use teardown or `finally` to close databases, timers,
  child processes, connections, and browser contexts before removing temporary data.
  Inspect cleanup after interruptions and report failures.
- Do not add browser E2E tooling without explicit need. Use the advertised
  `web-interaction` skill for a one-off browser check with an isolated profile.

## Documentation and delivery notes
- Copy useful contracts/procedures, not another project's deployment grants, package
  pins, branch names or store paths. Workbench owns coding execution; Show Manager
  owns its application state, devices and approved runtime.
- Give concise changed/checked/pending results in chat. Do not append task, approval,
  test, deployment or cleanup histories, routine PID/digest tables, or audit narratives
  to repository docs. Required source-review identity/drift checks still apply.
- Keep only operational receipts needed for release identity, uncertain-effect recovery,
  active diagnosis or rollback; no new audit framework. This does not authorize deleting
  retained runtime data or backups.
- Clean temporary test resources promptly and only within their owned scope. Preserve
  resources still needed for diagnosis/recovery and disclose why they remain.

## Environment & Configuration
- This runs on one host machine.
- Keep configuration small.
- Use ENV only for host, port, data root, Raspberry Pi SSH target, and public base URL.
- Keep fixed local values as code constants.
- Do not add toggles for fixed behavior.
- Do not add dev/prod behavior matrices.
- Default host config lives at:
  - `/home/devops/config/dev/show-manager.env`
- Example config lives at:
  - `config-examples/show-manager.env.example`
- Data root defaults to:
  - `/home/devops/data/dev/show-manager`
- Uploads live under:
  - `/home/devops/data/dev/show-manager/uploads`
- State lives under:
  - `/home/devops/data/dev/show-manager/state`
- Runtime files live under:
  - `/home/devops/data/dev/show-manager/runtime`
- Keep generated data out of git.

## Deployment Runtime
- Source edits and builds do not authorize deployment, a restart, or playback changes.
  Use the existing scripts only for an explicitly approved operation; never run install
  or restart commands as a routine validation step. Preserve configuration and live data.
- Single host process runs under `systemd`.
- Service name:
  - `show-manager`
- Service unit:
  - `deploy/systemd/show-manager.service`
- Repository runtime entrypoint:
  - `scripts/with-node.sh node dist/server/src/main.js`
  - The installed unit uses this wrapper; future unit changes need separate activation.
- Install or update service:
  - `./scripts/install-systemd-dev.sh`
- Restart service:
  - `./scripts/show-manager-restart.sh`
- Check service:
  - `./scripts/show-manager-status.sh`
- Status endpoints:
  - `GET /status`
  - `GET /api/status`

## Raspberry Pi Display Target
- Remote SSH target defaults to:
  - `rasp`
- Remote root is fixed:
  - `/home/pi/show-player`
- Active release path:
  - `/home/pi/show-player/active`
- Apply pushes only playlist media.
- Apply restarts `mpv` through `run-show.sh`.
- Keep remote-release handling simple.
- Default retention keeps 3 releases.

## Media Notes
- Supported images:
  - `.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`
- Supported videos:
  - `.mp4`, `.mov`, `.mkv`, `.webm`
- Host requires `ffmpeg`.
- Host requires `ffprobe`.
- Raspberry Pi requires `mpv`.
- Remote apply requires `ssh` and `scp`.

## Access Notes
- Tailnet access is trusted.
- Public access uses QR-session auth.
- Caddy handles public and tailnet routing.
- App should bind to localhost in public setup.
- Keep auth behavior direct and understandable.

## Notes
- `node_modules` is not committed.
- `dist/` is generated.
- Lockfile is committed.
- Keep startup deterministic.
- Avoid hidden migrations.
- Avoid implicit boot side effects.
- Prefer repairable JSON state files.
- Treat this as a useful household machine, not a platform product.
- Complex systems invite Cthulhu.
- This repo should not.
