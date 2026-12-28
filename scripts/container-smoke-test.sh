#!/usr/bin/env bash
# Builds the container image and executes it: the CLI help must print usage
# and exit 0, and the self-check mode must create the virtual audio devices
# and launch headful Chromium on Xvfb, then exit 0. Builds locally or in CI;
# nothing is pushed to any registry.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${IMAGE:-meet-ai-bot:smoke}"
DOCKER="${DOCKER:-docker}"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

"$DOCKER" build --platform linux/amd64 -t "$IMAGE" "$REPO_ROOT"

help_exit=0
"$DOCKER" run --rm --platform linux/amd64 "$IMAGE" --help >"$WORK_DIR/help.txt" 2>&1 || help_exit=$?
echo "help exit code: $help_exit"
[ "$help_exit" -eq 0 ] || { cat "$WORK_DIR/help.txt"; exit 1; }
grep -q 'Usage: meet-ai-bot' "$WORK_DIR/help.txt" || { cat "$WORK_DIR/help.txt"; exit 1; }

check_exit=0
"$DOCKER" run --rm --platform linux/amd64 --shm-size=1g "$IMAGE" self-check >"$WORK_DIR/self-check.txt" 2>&1 || check_exit=$?
echo "self-check exit code: $check_exit"
cat "$WORK_DIR/self-check.txt"
[ "$check_exit" -eq 0 ] || exit 1
for device in meet_speaker meet_speaker_source meet_mic meet_mic_source; do
  grep -q "\"$device\"" "$WORK_DIR/self-check.txt" || { echo "missing device $device"; exit 1; }
done
grep -q '"headless":false' "$WORK_DIR/self-check.txt" || { echo "chromium was not headful"; exit 1; }
echo "container smoke test passed"
