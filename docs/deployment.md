# Deployment (one household host)

Downtime is acceptable. Host deployment does not install/update the Pi player,
LAN gateway, frame schedule or Android APK. Source edits are not deployment.
All installs, dependency downloads, service changes, device actions and recovery
writes require explicit approval. Never use household data for disposable tests.

## Ordinary host deployment

One checkout (`main`), one service (`show-manager.service`), one listener
(`127.0.0.1:4791`). Use the installed tooling, not a historical checkout script:

```sh
/usr/local/lib/show-manager/show-manager-ops.py deploy FULL_APPROVED_COMMIT_SHA
```

Before approval, inspect the exact commit and its `package-lock.json` dependency
set. Make the commit available locally; fetching is a separate authorized source
operation. The deploy command never pulls an unknown branch tip. It requires a
clean checkout including untracked files and a fast-forward from the current HEAD;
deploying the current HEAD is also allowed. Do not edit the checkout or run builds
alongside deployment. Runtime-pin or service-definition changes require separate
host-tooling setup first, not an ordinary source deployment.

The command checks the installed runtime and mounted volume, the main configuration,
writable data directories and installed service identity before stopping anything.
Host config must use simple `NAME=value` lines (optionally quoted), with
`SHOW_MANAGER_HOST=127.0.0.1`, `SHOW_MANAGER_PORT=4791` and an existing absolute
`SHOW_MANAGER_DATA_ROOT`. Keep listener/data settings in the main config; the optional
secrets file must not override them. Configuration and secrets stay outside Git.

It stops only Show Manager, verifies its listener is gone, fast-forwards source,
runs guarded `npm ci --include=dev` and `npm run build`, then starts the existing
service. Current SQLite upgrades are additive and run during startup before HTTP
listen. There is no separate migration command, reset, seed or playlist import.
A future migration change must be reviewed explicitly; never substitute destructive
reset/seeding for forward upgrades. Startup resumes existing household automation
according to its persisted state; it is not a synthetic playback test.

Readiness checks require the systemd main process, expected command/cwd/control
group and exclusive loopback backend listener ownership. Caddy's separate tailnet
listener on the same port is left alone; wildcard backend binds are rejected.
Fresh bounded, proxy-bypassed full GETs
must return `ok` at `/status` and built HTML at `/photoframe/`, with the same active
process afterwards. This checks host delivery, not device rendering or playback.
`/api/status` is intentionally excluded: it contacts the Pi over SSH.

```sh
./scripts/show-manager-status.sh     # same installed checks; no SSH/ADB
./scripts/show-manager-restart.sh    # separately approved restart + readiness
```

## Serialization and failure

Deployment, restart, status and host-tooling installation share
`/home/devops/.local/state/show-manager/maintenance.lock`. Conflicting manual data
maintenance must use the same lock, for example (only after its own approval):

```sh
flock --nonblock --no-fork /home/devops/.local/state/show-manager/maintenance.lock \
  ./scripts/with-node.sh node scripts/youtube-cleanup-titles.mjs --limit 25
```

Use foreground commands only: no background workers or detached maintenance jobs.
Do not bypass the lock with raw service/build/import commands. Do not delete the
lock file to unlock it. SIGINT/TERM/HUP request cancellation between commands;
the deployment owner waits for its current command and any application systemd
jobs before releasing the lock. If the manager cannot confirm job completion, it
retains the lock until inspection can succeed. Never force-kill the owner to escape
this wait. SIGKILL, host failure or maintenance that bypasses this protocol requires
manual inspection of processes/jobs before another mutation; a free lock alone
is not proof an interrupted operation had no effects.

Failures identify the phase and stop; there is no automatic rollback, source reset
or recovery start. A failed build leaves the service stopped. Inspect the checkout,
scoped service status/journal and pending jobs before authorizing repair. Completed
source/dependency/database writes are not undone by cancellation. Do not blindly
rerun uncertain writes. Retain existing databases, uploads, signing keys, backups
and recovery copies. Historical source is not necessarily compatible with an
upgraded database; recovery is an explicitly approved operation, not an automatic
backwards migration.

## Host tooling / unit setup (separate approval)

From the reviewed clean source revision, with the exact Node pin already installed
and the existing main config/data directories prepared:

```sh
./scripts/install-systemd-dev.sh
```

This copies root-owned ops/Node launchers into `/usr/local/lib/show-manager` and
the unit into `/etc/systemd/system`, validates the unit and reloads systemd. It
**does not** install dependencies, build, enable, start or restart. On first setup,
prepare writable `uploads`, `state` and `runtime` under the approved data root;
boot enablement is a separate explicit `sudo systemctl enable show-manager.service`.
Then use the ordinary approved deployment. Sudo credentials must be available
beforehand (`sudo -n` fails rather than prompting midway).

The installed host launchers/unit survive checkout revision changes. Node selection
still uses the checkout's exact pin and refuses to install/fall back. Keep the
installed tooling current when deliberately changing that contract. Preserve any
existing recovery copies; [dependency storage](dependency-storage.md) identifies
the retained previous unit. Source edits here do not activate this setup.

For a separately approved **runtime-only pin cutover**, validate/review/commit the
pin and policy first, require the exact runtime already installed, then run the
host-tooling installer above and `./scripts/show-manager-restart.sh`. Keep the
existing dependencies and built application unchanged; do not use ordinary deploy
to bypass the runtime-pin restriction. Verify `/proc/<MainPID>/exe` resolves to the
new pinned runtime (and that executable reports its exact version), independent
`/system.slice/show-manager.service` ownership, loopback-only backend listening,
fresh `/status` health and the unauthenticated public protected-path denial. Pin
edits and launcher version output alone do not prove the live service changed.

## Pi and photoframe boundaries

- **Slideshow:** [Pi installation](../README.md#raspberry-pi-player-install) is a
  separate SSH operation. Normal Apply ships playlist media and starts/restarts
  only the player. Existing active/release bundles and the established three-release
  pruning policy are part of playback/recovery, not a new host deployment framework.
  This task does not change or authorize pruning. No host deploy reapplies a show.
- **LAN gateway:** follow [its runbook](photoframe-lan.md). It already installs its
  own script under `/opt`, independently of application history. Retain the installed
  script/unit before an approved replacement; stop only `photoframe-proxy.service`
  before replacing, validate, then start and check listener ownership and complete
  bounded HTTP requests. No shared ADB/TV/slideshow restart.
- **Frame schedule:** [pause the timer and stop its service](photoframe-schedule.md#inspectpause)
  before conflicting frame maintenance or replacing schedule files. Retain existing
  recovery copies; validate files and resume only the previously approved schedule.
- **APK:** [build/sign/install](../android/README.md#signing-and-updates) remains
  explicit and device-targeted. Keep the signing key and preferences; use `install -r`,
  never uninstall/reset as an ordinary update. Pause the schedule while updating the
  frame, verify the copied APK checksum, then perform approved physical acceptance.

Do not combine these independent components into an all-device deploy script.
