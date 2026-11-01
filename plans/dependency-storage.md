# Remaining dependency placement work

Project commands and the repository service/installer now use the guarded
[Node wrapper](../docs/dependency-storage.md), including the volume-backed npm
cache. The guarded household service unit is active; shared runtimes have not moved.

1. Coordinate shared mise metadata/cache and Node binary relocation through the
   [shared host plan](../../server-management/plans/dependency-storage.md).
   The current registration still resolves to `/opt/node-v24.22.2`. Preserve the
   existing exact pin and all Ruby/Node consumers; do not upgrade dependencies.
2. Before separately approved cleanup, confirm new writes land on the expected
   data volume and preserve the necessary rollback point. Existing caches,
   runtime copies and Android toolchains are not cleanup candidates by default.

Remove this plan when those remaining operations are complete.
