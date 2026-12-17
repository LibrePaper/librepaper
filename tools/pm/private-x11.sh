#!/usr/bin/env bash
# Private X11/session-bus launcher. Invoked by the opt-in mode wrappers.
mode=${1:?Expected ime, desktop or orca}
case "$mode" in ime|desktop|orca) ;; *) exit 2 ;; esac
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
repo_dir=$(cd -- "$script_dir/../.." && pwd)
run_dir=$(mktemp -d "${TMPDIR:-/tmp}/librepaper-x11.XXXXXXXX")
xvfb_pid=
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$xvfb_pid" ]]; then
    kill "$xvfb_pid" 2>/dev/null || true
    wait "$xvfb_pid" 2>/dev/null || true
  fi
  # Session services can still be unmounting their private gvfs directories.
  for ((attempt = 0; attempt < 20; attempt++)); do
    if rm -rf -- "$run_dir" 2>/dev/null; then break; fi
    sleep .1
  done
  [[ ! -d "$run_dir" ]] || rm -rf -- "$run_dir"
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

# Remove inherited desktop, accessibility and audio endpoints before creating a bus.
env -u DBUS_SESSION_BUS_ADDRESS -u DBUS_SESSION_BUS_PID -u WAYLAND_DISPLAY \
  -u IBUS_ADDRESS -u SESSION_MANAGER -u AT_SPI_BUS_ADDRESS -u SPEECHD_ADDRESS \
  -u PULSE_SERVER -u PIPEWIRE_REMOTE -u LIBREPAPER_PM_NATIVE_IME \
  -u LIBREPAPER_PM_DESKTOP_LINUX -u LIBREPAPER_PM_ORCA \
  HOME="$run_dir/home" XDG_RUNTIME_DIR="$run_dir/runtime" \
  XDG_CONFIG_HOME="$run_dir/config" XDG_CACHE_HOME="$run_dir/cache" XDG_DATA_HOME="$run_dir/data" \
  DISPLAY=":$display_number" XAUTHORITY="$run_dir/Xauthority" \
  XDG_SESSION_TYPE=x11 GDK_BACKEND=x11 GIO_USE_VFS=local \
  dbus-run-session -- bash -euo pipefail -c '
    children=()
    cleanup_children() {
      if [[ -n "${reader_pid:-}" ]]; then
        kill "$reader_pid" 2>/dev/null || true
        for ((n = 0; n < 30; n++)); do kill -0 "$reader_pid" 2>/dev/null || break; sleep .1; done
        kill -KILL "$reader_pid" 2>/dev/null || true
      fi
      for pid in "${children[@]}"; do kill "$pid" 2>/dev/null || true; done
      for pid in "${children[@]}"; do wait "$pid" 2>/dev/null || true; done
    }
    trap cleanup_children EXIT
    openbox --sm-disable &
    children+=("$!")
    case "$2" in
      ime)
        export LIBREPAPER_PM_NATIVE_IME=1 GTK_IM_MODULE=xim QT_IM_MODULE=ibus XMODIFIERS=@im=ibus
        dconf write /org/freedesktop/ibus/engine/anthy/common/input-mode 0
        ibus-daemon --xim --panel=disable --config=disable &
        children+=("$!")
        ready=false
        for ((attempt = 0; attempt < 100; attempt++)); do
          if ibus engine anthy 2>/dev/null; then ready=true; break; fi
          kill -0 "${children[1]}" 2>/dev/null || exit 1
          sleep .1
        done
        [[ "$ready" == true ]] || { echo "Private IBus could not activate Anthy." >&2; exit 1; }
        IBUS_ADDRESS=$(ibus address)
        export IBUS_ADDRESS
        ;;
      desktop) export LIBREPAPER_PM_DESKTOP_LINUX=1 ;;
      orca)
        export LIBREPAPER_PM_ORCA=1
        export LIBREPAPER_PM_ORCA_LOG="$3/orca.log"
        export SPEECHD_ADDRESS="unix_socket:$XDG_RUNTIME_DIR/speechd.sock"
        unset NO_AT_BRIDGE GTK_MODULES
        command -v sd_dummy >/dev/null || { echo "Add the Speech Dispatcher dummy module directory to PATH." >&2; exit 1; }
        mkdir -p "$3/speech-config" "$3/speech-log"
        cat > "$3/speech-config/speechd.conf" <<CONF
CommunicationMethod "unix_socket"
SocketPath "$XDG_RUNTIME_DIR/speechd.sock"
AddModule "dummy" "$(command -v sd_dummy)"
DefaultModule "dummy"
CONF
        speech-dispatcher --run-single --config-dir="$3/speech-config" --socket-path="$XDG_RUNTIME_DIR/speechd.sock" --pid-file="$3/speech.pid" --log-dir="$3/speech-log" &
        children+=("$!")
        for ((attempt = 0; attempt < 100; attempt++)); do
          [[ -S "$XDG_RUNTIME_DIR/speechd.sock" ]] && break
          sleep .1
        done
        [[ -S "$XDG_RUNTIME_DIR/speechd.sock" ]] || exit 1
        # The accessibility bus is activated on this private session bus only.
        bus=$(gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus --method org.a11y.Bus.GetAddress)
        [[ "$bus" == *unix:* ]] || exit 1
        export AT_SPI_BUS_ADDRESS="${bus:2:-3}"
        at-spi2-registryd &
        children+=("$!")
        for ((attempt = 0; attempt < 100; attempt++)); do
          if gdbus call --address "$AT_SPI_BUS_ADDRESS" --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.NameHasOwner org.a11y.atspi.Registry | grep -q true; then break; fi
          sleep .1
        done
        ((attempt < 100)) || { echo "Private AT-SPI registry unavailable." >&2; exit 1; }
        # Polling a block-buffered log can miss the last utterance until the
        # next keyboard event. Only change logging in this disposable profile.
        mkdir -p "$XDG_DATA_HOME/orca"
        cat > "$XDG_DATA_HOME/orca/orca-customizations.py" <<PYTHON
from orca import debug
if hasattr(debug.debugFile, "reconfigure"):
    debug.debugFile.reconfigure(line_buffering=True)
PYTHON
        orca --debug-file="$LIBREPAPER_PM_ORCA_LOG" &
        reader_pid=$!
        children+=("$reader_pid")
        for ((attempt = 0; attempt < 100; attempt++)); do
          kill -0 "$reader_pid" 2>/dev/null || exit 1
          if grep -q "SPEECH OUTPUT:" "$LIBREPAPER_PM_ORCA_LOG" 2>/dev/null; then break; fi
          sleep .1
        done
        ((attempt < 100)) || { echo "No startup speech from Orca." >&2; exit 1; }
        ;;
    esac
    cd -- "$1"
    node web/tests/browser/prosemirror-browser.mjs
  ' bash "$repo_dir" "$mode" "$run_dir"
