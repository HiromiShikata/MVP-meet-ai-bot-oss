#!/usr/bin/env bash
# Starts the virtual audio server (PipeWire with its PulseAudio-compatible
# socket and WirePlumber) and Xvfb, then runs either the self-check mode or
# the CLI with the arguments given to the container.
set -euo pipefail

APP_DIR=/app
DISPLAY_NUMBER=99
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/tmp/xdg-runtime-$(id -u)}"
export PULSE_SERVER="unix:${XDG_RUNTIME_DIR}/pulse/native"
export DISPLAY=":${DISPLAY_NUMBER}"
export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-/opt/ms-playwright}"

mkdir -p "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"

child_pids=()
stop_children() {
  for pid in "${child_pids[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
}
trap stop_children EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

wait_for_path() {
  local path="$1" label="$2"
  for _ in $(seq 1 100); do
    if [ -e "$path" ]; then return 0; fi
    sleep 0.2
  done
  echo "entrypoint: ${label} did not start (missing ${path})" >&2
  return 1
}

# WirePlumber needs a D-Bus session bus; without one it exits and no ports
# exist for the virtual devices to be linked.
export DBUS_SESSION_BUS_ADDRESS="unix:path=${XDG_RUNTIME_DIR}/bus"
dbus-daemon --session --address="$DBUS_SESSION_BUS_ADDRESS" --nopidfile --nofork \
  >"${XDG_RUNTIME_DIR}/dbus.log" 2>&1 &
child_pids+=("$!")
wait_for_path "${XDG_RUNTIME_DIR}/bus" "D-Bus session bus"

pipewire >"${XDG_RUNTIME_DIR}/pipewire.log" 2>&1 &
child_pids+=("$!")
wait_for_path "${XDG_RUNTIME_DIR}/pipewire-0" "pipewire"
pipewire-pulse >"${XDG_RUNTIME_DIR}/pipewire-pulse.log" 2>&1 &
child_pids+=("$!")
wait_for_path "${XDG_RUNTIME_DIR}/pulse/native" "pipewire-pulse"
wireplumber >"${XDG_RUNTIME_DIR}/wireplumber.log" 2>&1 &
child_pids+=("$!")

Xvfb ":${DISPLAY_NUMBER}" -screen 0 1280x720x24 -nolisten tcp >"${XDG_RUNTIME_DIR}/xvfb.log" 2>&1 &
child_pids+=("$!")
wait_for_path "/tmp/.X11-unix/X${DISPLAY_NUMBER}" "Xvfb"

# The graph is ready once WirePlumber answers; creating devices earlier races
# the port creation that pw-link depends on.
graph_ready=0
for _ in $(seq 1 150); do
  if wpctl status >/dev/null 2>&1; then graph_ready=1; break; fi
  sleep 0.2
done
if [ "$graph_ready" -ne 1 ]; then
  echo "entrypoint: WirePlumber did not become ready" >&2
  exit 1
fi

if [ "${1:-}" = "self-check" ]; then
  shift
  status=0
  node "${APP_DIR}/bin/adapter/entry-points/container/selfCheck.js" "$@" || status=$?
  exit "$status"
fi

node "${APP_DIR}/bin/adapter/entry-points/cli/index.js" "$@"
