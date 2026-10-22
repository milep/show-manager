# Show Manager Beads storage

Use the installed native `bd` from this repository. The main checkout's `.beads/`
is Show Manager's embedded Dolt store, with database/prefix `sm`. Native linked
Git-worktree discovery uses the same store; do not initialize another backlog.
Verify selection with `bd where` before task operations. There is no project
launcher or dependency on the Workbench checkout.

Beads tracks remaining work, dependencies and status. Markdown holds design and
constraints, not a second backlog. The shared Workbench runtime supplies the task
workflow; the coordinator accepts and closes work, not helpers.

Do not export `BEADS_DIR` globally or inherit another project's override. Missing
or ambiguous stores require investigation and approval, not reinitialization or
fallback to Workbench/WART.

## Local policy and backup

`config.yaml` disables Beads Git operations, remote sync/push, automatic exports,
staging and automatic backups. Do not install hooks or change global Git settings.
Native embedded Beads owns database locking; keep same-store operations sequential
and inspect uncertain mutations before another action. Agent commits still follow
[AGENTS.md](../AGENTS.md).

The configured native Dolt backup destination is
`/home/devops/.local/state/workbench-beads/backups/show-manager`, separate from
Workbench and WART. Run `bd backup sync` after mutation batches and inspect
`bd backup status`. This preserves database state, history and working sets, not
just issue JSONL exports. It does not back up `config.yaml` or `metadata.json`.
Same-host copies do not protect against host/disk loss; off-host backup or remote
sync needs separate approval. Restore into a fresh isolated store first, never
over the live backlog as a routine check.

Database files, runtime files, backup destination/sync receipts and optional
`issues.jsonl` exports stay local and ignored by Git. Only configuration,
metadata and documentation belong in Git. Do not copy another project's identity
or backlog.
