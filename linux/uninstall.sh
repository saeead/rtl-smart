#!/usr/bin/env bash
# RTL Smart uninstaller for Linux: restores the original Pake binaries and
# removes the runtime directory.
set -euo pipefail

RTL_HOME="${RTL_SMART_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/rtl-smart}"
STATE_FILE="$RTL_HOME/install-state.tsv"
MARKER="# RTL-Smart wrapper"
KEEP_RUNTIME=0
APPS=()

usage() {
  cat <<EOF
Usage: linux/uninstall.sh [options] [--app /path/to/pake-app]...

Restores the original application binaries wrapped by linux/install.sh and
removes the RTL Smart runtime directory.

Options:
  --app PATH       Restore this executable (may be given multiple times).
  --keep-runtime   Keep $RTL_HOME (config, logs, hook).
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

restore_one() { # restore_one <exe>
  local exe="$1" orig="$1.rtl-orig" dir
  dir="$(dirname "$exe")"
  if [ ! -f "$orig" ]; then
    warn "original backup not found: $orig"
    return 1
  fi
  if [ -f "$exe" ] && ! is_wrapper "$exe"; then
    warn "$exe is not an RTL Smart wrapper; leaving it untouched (backup kept at $orig)"
    return 1
  fi
  run_priv "$dir" mv -f "$orig" "$exe"
  say "  [OK] restored $exe"
  return 0
}

FAILED=0
RESTORED=0

if [ "${#APPS[@]}" -gt 0 ]; then
  for exe in "${APPS[@]}"; do
    if restore_one "$exe"; then RESTORED=$((RESTORED + 1)); else FAILED=$((FAILED + 1)); fi
  done
elif [ -f "$STATE_FILE" ]; then
  while IFS=$'\t' read -r exe orig name; do
    [ -n "${exe:-}" ] || continue
    if restore_one "$exe"; then RESTORED=$((RESTORED + 1)); else FAILED=$((FAILED + 1)); fi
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
