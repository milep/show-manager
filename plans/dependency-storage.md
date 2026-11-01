# Dependency placement on the data volume

Planning only; no household-service restart, media move or device operation.
Follow the [shared host plan](../../server-management/plans/dependency-storage.md).

## Remaining work

1. Keep the existing mise Node pin. Source, dist and node_modules already reside
   on the data volume; do not create an extra shared node_modules tree or run a
   build/install over the served instance as a disposable check.
2. Point approved npm installs at the shared volume-backed npm cache. Preserve
   package-lock.json and npm authentication settings. Coordinate shared mise
   storage through the host plan; runtime selection and disk placement are
   separate from upgrading dependency versions.
3. Preserve the existing volume-local Android JDK, SDK, Gradle cache, signing
   state and wrapper. They are not cleanup candidates or a reason to move Java
   back to the system drive.
4. When changing the service runtime boundary, update its repository-owned unit
   and install/start scripts together, check volume readiness and the exact
   installed mise pin, and prohibit package downloads at service start. Do not
   change current boot/restart behavior.
5. Check native better-sqlite3 loading and relevant isolated tests/builds away
   from the live dist directory. After a separately authorized activation, verify
   the intended independent manager and direct local status response, with no
   SSH/ADB/playback effects. Confirm cache writes use sdb before approved cleanup.

Household state, uploads, credentials and private browser profiles remain
untouched. Use short chat results and a necessary rollback point, not audit
archives. Update development/service docs and remove this plan after completion.
