#!/usr/bin/env bash
# RTL Smart uninstaller for macOS: restores the original Pake binaries,
# re-signs the bundles ad-hoc and removes the runtime directory.
set -euo pipefail

RTL_HOME="${RTL_SMART_HOME:-$HOME/.local/share/rtl-smart}"
STATE_FILE="$RTL_HOME/install-state.tsv"
MARKER="# RTL-Smart wrapper"
KEEP_RUNTIME=0
APPS=()

usage() {
  cat <<EOF
Usage: macos/uninstall.sh [options] [--app /Applications/DeepSeek.app]...

Restores the original application binaries wrapped by macos/install.sh and
removes the RTL Smart runtime directory.

Options:
  --app PATH       Restore this .app bundle (may be given multiple times).
  --keep-runtime   Keep $RTL_HOME (config, hook).
  -h, --help       Show this help.
EOF
}

say() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --app)
      [ $# -ge 2 ] || die "--app needs a path"
      APPS+=("$2"); shift 2 ;;
    --app=*) APPS+=("${1#--app=}"); shift ;;
    --keep-runtime) KEEP_RUNTIME=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) die "unknown option: $1 (see --help)" ;;
    *) APPS+=("$1"); shift ;;
  esac
done

is_wrapper() {
  [ -f "$1" ] && grep -qF "$MARKER" "$1" 2>/dev/null
}

run_priv() { # run_priv <dir-that-must-be-writable> <command...>
  local dir="$1"; shift
  if [ "$(id -u)" -eq 0 ] || [ -w "$dir" ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    die "root privileges are required to modify $dir (install sudo or run as root)"
  fi
}

plist_value() { # plist_value <app> <key>
  /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist" 2>/dev/null || true
}

resign_app() { # resign_app <app>
  local app="$1"
  if command -v codesign >/dev/null 2>&1; then
    if ! run_priv "$app/Contents/MacOS" codesign --force --deep --sign - "$app" >/dev/null 2>&1; then
      warn "codesign failed for $app; the app may refuse to start until it is re-signed"
    fi
  fi
  run_priv "$app/Contents/MacOS" xattr -dr com.apple.quarantine "$app" >/dev/null 2>&1 || true
}

restore_one() { # restore_one <app>
  local app="${1%/}" exec_name exec_path orig dir
  if [ ! -d "$app" ]; then
    warn "not an application bundle: $app"
    return 1
  fi
  exec_name="$(plist_value "$app" CFBundleExecutable)"
  if [ -z "$exec_name" ]; then
    warn "$(basename "$app"): CFBundleExecutable missing in Info.plist"
    return 1
  fi
  exec_path="$app/Contents/MacOS/$exec_name"
  orig="$exec_path.rtl-orig"
  dir="$app/Contents/MacOS"
  if [ ! -f "$orig" ]; then
    warn "original backup not found: $orig"
    return 1
  fi
  if [ -f "$exec_path" ] && ! is_wrapper "$exec_path"; then
    warn "$exec_path is not an RTL Smart wrapper; leaving it untouched (backup kept at $orig)"
    return 1
  fi
  if pgrep -f "$exec_path" >/dev/null 2>&1; then
    warn "$(basename "$app") is running; quit it first and run this script again"
    return 1
  fi
  run_priv "$dir" mv -f "$orig" "$exec_path"
  resign_app "$app"
  say "  [OK] restored $app"
  return 0
}

FAILED=0
RESTORED=0

if [ "${#APPS[@]}" -gt 0 ]; then
  for app in "${APPS[@]}"; do
    if restore_one "$app"; then RESTORED=$((RESTORED + 1)); else FAILED=$((FAILED + 1)); fi
  done
elif [ -f "$STATE_FILE" ]; then
  while IFS=$'\t' read -r app exec_path orig; do
    [ -n "${app:-}" ] || continue
    if restore_one "$app"; then RESTORED=$((RESTORED + 1)); else FAILED=$((FAILED + 1)); fi
  done < "$STATE_FILE"
else
  say "No wrapped applications recorded in $STATE_FILE."
fi

if [ "$KEEP_RUNTIME" -eq 0 ]; then
  case "$RTL_HOME" in
    ""|"/"|"$HOME") die "refusing to remove unsafe runtime path: '$RTL_HOME'" ;;
  esac
  rm -rf "$RTL_HOME"
  say "Removed runtime: $RTL_HOME"
else
  rm -f "$STATE_FILE"
fi

say "Done. Restored: $RESTORED, failed: $FAILED."
[ "$FAILED" -eq 0 ]
