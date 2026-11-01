# Remaining dependency placement work

Project commands and the repository service/installer now use the guarded
[Node wrapper](../docs/dependency-storage.md), including the volume-backed npm
cache. This does not migrate shared runtimes or activate the service unit.

1. Coordinate shared mise metadata/cache and Node binary relocation through the
   [shared host plan](../../server-management/plans/dependency-storage.md).
   The current registration still resolves to `/opt/node-v24.22.2`. Preserve the
   existing exact pin and all Ruby/Node consumers; do not upgrade dependencies.
2. After separately authorized activation, verify the installed unit, intended
   independent systemd process and fresh bounded direct local status response.
   Do not trigger SSH/ADB/playback or touch household state/uploads/credentials.
3. Before separately approved cleanup, confirm new writes land on the expected
   data volume and preserve the necessary rollback point. Existing caches,
   runtime copies and Android toolchains are not cleanup candidates by default.

Remove this plan when those remaining operations are complete.
