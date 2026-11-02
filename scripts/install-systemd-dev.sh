#!/usr/bin/env bash
set -euo pipefail
phase=preflight
trap 'echo "Failed host-tooling install phase: $phase (no application deployment performed)" >&2' ERR

REPO_DIR="/home/devops/workspace/projects/show-manager"
TOOLS="/usr/local/lib/show-manager"
LOCK_DIR="/home/devops/.local/state/show-manager"
[[ $(id -un) == devops ]] || { echo 'Run as devops' >&2; exit 1; }
cd "$REPO_DIR"
mkdir -p "$LOCK_DIR"
exec 9>"$LOCK_DIR/maintenance.lock"
flock -n 9 || { echo 'Another deployment/maintenance operation holds the lock' >&2; exit 1; }
cancelled=0
trap 'cancelled=1; echo "Cancellation requested during $phase; waiting for the current command." >&2' INT TERM HUP
run() {
  (( cancelled == 0 )) || exit 130
  local status=0
  # Bash defers its trap while waiting; the child must not abandon a systemd job.
  (trap '' INT TERM HUP; "$@") || status=$?
  (( cancelled == 0 )) || exit 130
  return "$status"
}
run bash -c 'set -e; status=$(git status --porcelain --untracked-files=all); [[ -z $status ]] || { echo "Checkout must be clean" >&2; exit 1; }'
run ./scripts/with-node.sh node --version
[[ -f /home/devops/config/dev/show-manager.env ]]
phase=validation
run python3 -c 'import ast; from pathlib import Path; ast.parse(Path("scripts/show-manager-ops.py").read_text())'
phase=installation
run sudo -n install -d -o root -g root -m 0755 "$TOOLS"
run sudo -n install -o root -g root -m 0755 scripts/with-node.sh scripts/show-manager-ops.py "$TOOLS/"
phase='unit validation'
run systemd-analyze verify deploy/systemd/show-manager.service
phase='unit installation'
run sudo -n install -o root -g root -m 0644 deploy/systemd/show-manager.service /etc/systemd/system/show-manager.service
run sudo -n systemctl daemon-reload
echo 'Host tooling/unit installed only. No dependencies installed, build, enable, start or restart.'
echo 'Use the approved deployment procedure in docs/deployment.md.'
