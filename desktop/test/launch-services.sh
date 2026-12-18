#!/bin/sh
# Starts a packaged keyhtml.app the way the Finder does, through LaunchServices, and stays until the app
# quits. For the smoke test of the sandboxed (Mac App Store) build: only an app started this way is handed
# the files of a later `open -a`, which is how the test grants it a folder with no panel to click.
# The KEYHTML_* variables and the arguments are passed on; what the app prints comes back through two pipes.
#
# Usage: KEYHTML_DESKTOP_BUNDLE=/path/to/keyhtml.app test/launch-services.sh [arguments for the app]
dir="$(mktemp -d "${TMPDIR:-/tmp}/keyhtml-launch.XXXXXX")" || exit 1
trap 'rm -rf "$dir"' EXIT
mkfifo "$dir/out" "$dir/err" || exit 1
cat "$dir/out" &
out=$!
cat "$dir/err" >&2 &
err=$!
set -- --args "$@"
for name in $(env | sed -n 's/^\(KEYHTML_[A-Z0-9_]*\)=.*/\1/p'); do
  eval "value=\$$name"
  set -- --env "$name=$value" "$@"
done
open -n -g -a "$KEYHTML_DESKTOP_BUNDLE" --stdout "$dir/out" --stderr "$dir/err" "$@" || { kill $out $err; exit 1; }
wait
