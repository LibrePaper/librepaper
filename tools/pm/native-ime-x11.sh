#!/usr/bin/env bash
# Run the opt-in native IBus/Anthy browser case on a private X11 display.
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
repo_dir=$(cd -- "$script_dir/../.." && pwd)
run_dir=$(mktemp -d "${TMPDIR:-/tmp}/librepaper-ime.XXXXXXXX")
xvfb_pid=
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$xvfb_pid" ]]; then
    kill "$xvfb_pid" 2>/dev/null || true
    wait "$xvfb_pid" 2>/dev/null || true
  fi
  rm -rf -- "$run_dir"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -m 700 "$run_dir/home" "$run_dir/runtime" "$run_dir/config" "$run_dir/cache" "$run_dir/data"
touch "$run_dir/Xauthority"
chmod 600 "$run_dir/Xauthority"
cookie=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
# Xvfb consumes the cookie; the client's actual display entry is added below.
xauth -f "$run_dir/Xauthority" add :0 MIT-MAGIC-COOKIE-1 "$cookie"
Xvfb -displayfd 3 -screen 0 1280x900x24 -nolisten tcp -auth "$run_dir/Xauthority" \
  3>"$run_dir/display" >"$run_dir/xvfb.log" 2>&1 &
xvfb_pid=$!
for ((attempt = 0; attempt < 100; attempt++)); do
  [[ -s "$run_dir/display" ]] && break
  if ! kill -0 "$xvfb_pid" 2>/dev/null; then
    cat "$run_dir/xvfb.log" >&2
    exit 1
  fi
  sleep .05
done
if [[ ! -s "$run_dir/display" ]]; then
  echo 'Private Xvfb did not publish a display.' >&2
  exit 1
fi
read -r display_number < "$run_dir/display"
[[ "$display_number" =~ ^[0-9]+$ ]]
xauth -f "$run_dir/Xauthority" add ":$display_number" MIT-MAGIC-COOKIE-1 "$cookie"

# Never inherit the user's session bus, Wayland socket or X11 credentials.
# The private session bus ends with the browser command and owns its IBus daemon.
env -u DBUS_SESSION_BUS_ADDRESS -u DBUS_SESSION_BUS_PID -u WAYLAND_DISPLAY \
  -u IBUS_ADDRESS -u SESSION_MANAGER \
  HOME="$run_dir/home" XDG_RUNTIME_DIR="$run_dir/runtime" \
  XDG_CONFIG_HOME="$run_dir/config" XDG_CACHE_HOME="$run_dir/cache" XDG_DATA_HOME="$run_dir/data" \
  DISPLAY=":$display_number" XAUTHORITY="$run_dir/Xauthority" \
  XDG_SESSION_TYPE=x11 GDK_BACKEND=x11 GTK_IM_MODULE=xim QT_IM_MODULE=ibus XMODIFIERS=@im=ibus \
  LIBREPAPER_PM_NATIVE_IME=1 \
  dbus-run-session -- bash -euo pipefail -c '
    ibus_pid=
    openbox --sm-disable &
    wm_pid=$!
    cleanup_ibus() {
      kill "$wm_pid" 2>/dev/null || true
      wait "$wm_pid" 2>/dev/null || true
      if [[ -n "$ibus_pid" ]]; then
        kill "$ibus_pid" 2>/dev/null || true
        wait "$ibus_pid" 2>/dev/null || true
      fi
    }
    trap cleanup_ibus EXIT
    # Anthy defaults to Latin input. Use Hiragana in this private profile.
    dconf write /org/freedesktop/ibus/engine/anthy/common/input-mode 0
    ibus-daemon --xim --panel=disable --config=disable &
    ibus_pid=$!
    ready=false
    for ((attempt = 0; attempt < 100; attempt++)); do
      if ibus engine anthy 2>/dev/null; then ready=true; break; fi
      kill -0 "$ibus_pid" 2>/dev/null || exit 1
      sleep .1
    done
    if [[ "$ready" != true ]]; then
      echo "Private IBus could not activate Anthy." >&2
      exit 1
    fi
    export IBUS_ADDRESS=$(ibus address)
    cd -- "$1"
    node web/tests/browser/prosemirror-browser.mjs
  ' bash "$repo_dir"
