#!/usr/bin/env bash
# Installed .deb smoke test, intended for an ephemeral Ubuntu 24.04 desktop.
# Only the synthetic map and this test's file-manager selection are captured.
set -euo pipefail
if [[ ${1:-} != --inside ]]; then
  mkdir -p "${1:-test-results/linux}"
  export artifacts
  artifacts=$(realpath "${1:-test-results/linux}")
  export sandbox
  sandbox=$(mktemp -d /tmp/cartographer-XXXXXXXX)
  trap 'rm -rf -- "$sandbox"' EXIT
  # Isolate GTK bookmarks, recent files, dconf, web caches, and the session bus.
  export HOME="$sandbox/home" XDG_CONFIG_HOME="$sandbox/config" XDG_CACHE_HOME="$sandbox/cache"
  export XDG_DATA_HOME="$sandbox/data" XDG_RUNTIME_DIR="$sandbox/runtime"
  mkdir -p -m 700 "$HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME" "$XDG_RUNTIME_DIR"
  export GDK_BACKEND=x11 GDK_SCALE=1 GTK_THEME=Adwaita:dark LIBGL_ALWAYS_SOFTWARE=1
  export WEBKIT_DMABUF_RENDERER_FORCE_SHM=1 OMP_THREAD_LIMIT=1 LC_ALL=C.UTF-8
  # Activate D-Bus services with the same private X display as the app.
  timeout 150s xvfb-run -a -s '-screen 0 1400x960x24 +extension GLX' \
    dbus-run-session -- bash "$0" --inside
  exit
fi

: "${sandbox:?}" "${artifacts:?}"
fail() {
  if [[ -n ${app:-} ]]; then
    import -silent -window root "$artifacts/failure.png" || true
    tail -n 12 "$sandbox/app.log" || true
  fi
  echo "Linux smoke test failed during $1" >&2; exit 1; }
wait_window() {
  local pattern="$1" window
  for _ in {1..75}; do
    window=$(xdotool search --onlyvisible --name "$pattern" 2>/dev/null | head -n 1 || true)
    if [[ -n $window ]]; then echo "$window"; return; fi
    sleep .2
  done
  fail "window lookup ($pattern)"
}
input() { xdotool key --clearmodifiers "$1"; sleep .35; }
capture() {
  xdotool mousemove 1390 950
  sleep .8
  import -silent -window "$app" "$sandbox/$1.png"
}
# Require the ranked synthetic filename, independently of the selected parcel.
has_sample() {
  convert "$sandbox/$1.png" -gravity East -crop 350x740+0+0 +repage \
    -resize 200% -colorspace Gray -negate -contrast-stretch 1%x2% png:- |
    tesseract stdin stdout --psm 11 2>/dev/null | grep -Ei "$2" >/dev/null
}
check_map() {
  local name="$1" pattern="$2"
  for _ in {1..10}; do
    capture "$name"
    if has_sample "$name" "$pattern"; then return; fi
  done
  fail "$name (ranked sample was not visible)"
}
save() { cp "$sandbox/$1.png" "$artifacts/$1.png"; }
# A tooltip, clock tick or status change cannot satisfy the map-area test.
difference() {
  local a="$1" b="$2" pixels
  for name in "$a" "$b"; do
    convert "$sandbox/$name.png" -crop 750x350+80+205 +repage "$sandbox/$name-map.png"
  done
  pixels=$(compare -metric AE -fuzz 6% "$sandbox/$a-map.png" "$sandbox/$b-map.png" null: 2>&1) || [[ $? == 1 ]]
  [[ $pixels =~ ^[0-9]+$ ]] || fail "map comparison"
  echo "$a to $b changed $pixels map pixels"
  if [[ ${3:-change} == stable ]]; then
    ((pixels < 300)) || fail "stationary middle click"
  else
    ((pixels > 2500)) || fail "$a to $b"
  fi
}
drag() {
  local button="$1" dx="$2" dy="$3"
  xdotool mousemove --window "$app" 350 400 mousedown "$button"
  for step in {1..10}; do
    xdotool mousemove --window "$app" "$((350 + dx * step / 10))" "$((400 + dy * step / 10))"
    sleep .05
  done
  xdotool mouseup "$button"
}

{
  grep '^PRETTY_NAME=' /etc/os-release
  dpkg-query -W libwebkit2gtk-4.1-0
  glxinfo -B | grep -E 'OpenGL (vendor|renderer|version) string'
} | tee "$artifacts/environment.txt"

sample="$HOME/Documents"
mkdir -p "$sample/Projects/Studio/Archive" "$sample/Recordings" "$sample/Notes"
dd if=/dev/zero of="$sample/Projects/Studio/Archive/Studio.vhdx" bs=1M count=8 status=none
dd if=/dev/zero of="$sample/Recordings/Workshop.mp4" bs=1M count=3 status=none
for n in {1..80}; do echo "$n" > "$sample/Notes/Page-$n.txt"; done

openbox >"$sandbox/wm.log" 2>&1 &
wm=$!
sleep 1
disk-cartographer >"$sandbox/app.log" 2>&1 &
pid=$!
trap 'kill "$pid" "$wm" 2>/dev/null || true' EXIT
app=$(wait_window '^Disk Cartographer$')
xdotool windowsize "$app" 1280 800 windowmove "$app" 50 55 windowactivate --sync "$app"
sleep 3
input ctrl+o
picker=$(wait_window 'Choose a folder to map')
xdotool windowactivate --sync "$picker"
# A fresh GTK session starts on Recent. The temporary home contains a
# single visible folder. Select it directly, without relying on completion.
input alt+Home
sleep 1
eval "$(xdotool getwindowgeometry --shell "$picker")"
xdotool mousemove --window "$picker" 270 87 click 1
sleep .5
import -silent -window "$picker" "$artifacts/chooser.png"
xdotool mousemove --window "$picker" "$((WIDTH-70))" "$((HEIGHT-24))" click 1
sleep 1
if xdotool search --onlyvisible --name 'Choose a folder to map' >/dev/null; then
  # The folder view can have a taller toolbar at a larger font size.
  input alt+Home
  sleep .5
  xdotool mousemove --window "$picker" 270 100 click 1
  sleep .5
  xdotool mousemove --window "$picker" "$((WIDTH-70))" "$((HEIGHT-24))" click 1
  sleep 1
fi
if xdotool search --onlyvisible --name 'Choose a folder to map' >/dev/null; then fail 'GTK folder picker'; fi
xdotool windowactivate --sync "$app"
check_map default 'studio|vhdx'
save default
# Select the dominant raised parcel in the left part of the map.
xdotool mousemove --window "$app" 330 390 click 1
capture selected
save selected
drag 2 136 -83
capture rotated
difference selected rotated
save rotated
drag 1 72 40
capture panned
difference rotated panned
xdotool mousemove --window "$app" 330 390 click 4
capture zoomed
difference panned zoomed
input f
capture flat
difference zoomed flat
save flat
xdotool mousemove --window "$app" 320 330 click 2
capture stationary
difference flat stationary stable
drag 2 -98 72
capture orbit
difference stationary orbit
input 3
input shift+Left
capture keyboard
difference orbit keyboard
save keyboard
input 0
capture reset
difference keyboard reset

# Selection should have persisted through every camera change.
input ctrl+Return
manager=$(wait_window 'Archive')
xdotool windowactivate --sync "$manager"
sleep 1
import -silent -window "$manager" "$sandbox/reveal.png"
if convert "$sandbox/reveal.png" -resize 180% -colorspace Gray png:- |
    tesseract stdin stdout --psm 11 2>/dev/null | grep -Ei 'studio|vhdx' >/dev/null; then
  save reveal
else
  fail 'Nautilus did not display the synthetic item'
fi
input alt+F4
xdotool windowactivate --sync "$app"
dd if=/dev/zero of="$sample/Recordings/Interview.mp4" bs=1M count=10 status=none
input ctrl+r
check_map rescan 'interview'
save rescan
# Make the scan long enough to cancel. These empty files exist only under
# the private home and are removed with this test's temporary directory.
python3 - "$sample" <<'PY'
import pathlib
import sys

root = pathlib.Path(sys.argv[1]) / "Frames"
for group in range(128):
    directory = root / str(group)
    directory.mkdir(parents=True)
    for index in range(1024):
        (directory / f"{index}.txt").touch()
PY
# The progress screen has only one focusable control, Cancel.
xdotool key --clearmodifiers ctrl+r sleep .08 key Tab key Return
cancelled=false
for _ in {1..6}; do
  capture cancelled
  if convert "$sandbox/cancelled.png" -crop 900x110+0+58 +repage \
      -resize 250% -colorspace Gray -negate -contrast-stretch 1%x2% png:- |
      tesseract stdin stdout --psm 11 2>/dev/null | grep -Ei 'cancelled|partial' >/dev/null; then
    cancelled=true
    break
  fi
done
$cancelled || fail 'cancelling a live scan'
save cancelled
input alt+F4
for _ in {1..30}; do
  if ! kill -0 "$pid" 2>/dev/null; then
    wait "$pid"
    echo "Installed Linux desktop smoke test passed."
    exit 0
  fi
  sleep .2
done
fail 'shutting down the application'
