#!/usr/bin/env bash
set -euo pipefail

# The installed service launcher survives source changes, including older revisions.
if [[ ${BASH_SOURCE[0]} == /usr/local/lib/show-manager/with-node.sh ]]; then
  repo_root=/home/devops/workspace/projects/show-manager
else
  repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
fi
volume=/mnt/HC_Volume_105934557
volume_uuid=a0064c9a-56c2-48f2-8485-173347749e77

fail() { echo "$*" >&2; exit 1; }

case "${1:-}" in
  node|npm) command=$1; shift ;;
  *) fail "Usage: scripts/with-node.sh node|npm [arguments...]" ;;
esac

[[ $(id -un) == devops ]] || fail "Run as devops; do not mix other users into the shared npm cache."

# Check the actual mount, not a directory left behind on the system disk.
mounted_uuid=$(findmnt --mountpoint "$volume" -rn -o UUID) ||
  fail "Cannot verify the data volume at $volume; no command was run."
[[ $mounted_uuid == "$volume_uuid" ]] ||
  fail "Expected data volume is not mounted at $volume; no command was run."

cd -- "$repo_root"
pin=$(sed -nE 's/^node = "([0-9]+\.[0-9]+\.[0-9]+)"$/\1/p' mise.toml)
[[ $pin =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "Expected one exact Node version in mise.toml."

mise="$HOME/.local/bin/mise"
[[ -x "$mise" ]] || fail "Missing $mise; runtime setup needs approval."
# Lookup only: do not load hooks, install a runtime, or fall back to PATH.
export MISE_AUTO_INSTALL=0
runtime=$("$mise" --no-config where "node@$pin") ||
  fail "Node $pin is not installed in mise; runtime setup needs approval."
[[ -x "$runtime/bin/node" && -x "$runtime/bin/npm" ]] ||
  fail "Incomplete mise Node $pin installation."
installed_version=$("$runtime/bin/node" --version) ||
  fail "Installed Node version check failed; no command was run."
[[ $installed_version == "v$pin" ]] ||
  fail "Installed Node does not match mise.toml ($pin)."

export PATH="$runtime/bin:$PATH"
unset NPM_CONFIG_CACHE
export npm_config_cache="$volume/workspace/cache/npm"
exec "$runtime/bin/$command" "$@"
