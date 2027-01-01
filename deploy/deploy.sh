#!/bin/bash
# Run on your own computer: copies the app to the board and restarts it.   ./deploy/deploy.sh [you@address]
# The first time, before setup.sh has named it planeboard:   FIRST=1 ./deploy/deploy.sh you@address
set -euo pipefail
BOARD="${1:-${BOARD:-$USER@planeboard.local}}"
cd "$(dirname "$0")/.."
ssh "$BOARD" "FIRST=${FIRST:+1}"'; [ -n "$FIRST" ] || [ "$(hostname)" = planeboard ] || { echo "Not the plane board, stopping." >&2; exit 1; }; mkdir -p ~/planeboard/app'
COPYFILE_DISABLE=1 tar --no-xattrs --exclude .git --exclude .DS_Store -cf - . | ssh "$BOARD" 'tar -xf - -C ~/planeboard/app'
ssh "$BOARD" 'if systemctl --user cat planeboard >/dev/null 2>&1; then systemctl --user restart planeboard; sleep 2; systemctl --user is-active planeboard; else echo "Copied. Setup has not been run yet."; fi'
