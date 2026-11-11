# Dependency storage and Node commands

Use `./scripts/with-node.sh node …` or `./scripts/with-node.sh npm …` from this
checkout for development, tests, builds and approved dependency installation.
The wrapper selects the exact `mise.toml` pin from the existing user's installed
mise runtimes. It verifies the executable's version and never installs a runtime,
loads mise hooks or falls back to a different Node on PATH.

Before running either command, it requires the data volume mounted at
`/mnt/HC_Volume_105934557`, UUID `a0064c9a-56c2-48f2-8485-173347749e77`.
It runs as `devops` and points npm's cache/logs at `workspace/cache/npm` on that
volume, overriding inherited cache paths without replacing `.npmrc`, user
configuration or authentication. Do not run it with sudo or mix root's cache into
this directory. Existing privileged maintenance commands retain their own rules.

Source, `node_modules` and `dist` already live on the volume. Keep dependencies
project-local; install only the approved `package-lock.json` set with the wrapper's
`npm ci`. Do not run install/build checks over the served household instance.
Use an isolated source checkout with its own build output and temporary data.
The existing Android wrapper continues to own its volume-local JDK/SDK, Gradle
cache, temporary files and signing state; this Node wrapper does not change them.

## Service boundary

The repository unit requires the volume mount and starts through a separately
installed `/usr/local/lib/show-manager/with-node.sh`, independent of historical
checkout scripts. Installing this tooling/unit is separate from deployment and
requires approval; source edits do not activate it. Startup does not invoke npm,
download tools or install dependencies. User/group, boot enablement, restart policy
and shutdown timeout are unchanged. The [deployment runbook](deployment.md) owns
the locked stop/update/dependency-install/build/start procedure.

Future source edits do not update the installed unit or running process. Activate
changes only in an approved maintenance window; verify the intended systemd
process/control group and make a fresh bounded read-only request to
`http://127.0.0.1:4791/status`, bypassing proxies. Use `/status`, not `/api/status`:
the latter queries the Pi over SSH. No playback, SSH or ADB checks are needed
for this runtime-only operation.

The unit from before installed-host-tooling setup is retained at
`/mnt/HC_Volume_105934557/workspace/runtimes/rollback/show-manager-service/show-manager.service.before-installed-tools`.
The older `show-manager.service` copy in the same directory is also retained.
For an approved unit-only rollback, restore the intended retained file to
`/etc/systemd/system/show-manager.service`, reload systemd, restart only
`show-manager.service`, and repeat the direct health/ownership checks.

The registered Node binary is volume-backed: the stable `/opt/node-v24.22.3`
path resolves to `/mnt/HC_Volume_105934557/system-toolchains/node/24.22.3`, outside
the user-owned workspace. Shared mise/npm caches are also volume-backed through
their documented paths. The exact project pin is `24.22.3`; retain the older
`24.22.2` runtime/compatibility paths for other pinned callers and recovery, not
as security-cleared execution targets.
Do not delete retained caches/runtime copies as routine project work; shared
placement and recovery are in the [host reference](../../server-management/SYSTEM.md#shared-installed-runtime-storage).
