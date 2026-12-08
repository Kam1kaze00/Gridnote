#!/bin/zsh
set -euo pipefail
setopt extendedglob
if (( $# )) && [[ $# != 2 || $1 != --export-reader-fixture ]]; then
  print -u2 "Usage: $0 [--export-reader-fixture output.pdf]"
  exit 2
fi
output=${2:-}
[[ -z "$output" ]] || output=${output:A}
cd "${0:A:h:h}"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
python3 scripts/sparkle.py "$scratch/sparkle"
sparkle=(-F "$scratch/sparkle" -Xlinker -rpath -Xlinker "$scratch/sparkle")
python3 scripts/native_pdf_resources.py "$scratch"
cp web/reference.{html,css,js} "$scratch/"
cp Tests/fixtures/exercise.{png,pdf} "$scratch/"
swiftc -swift-version 5 "${sparkle[@]}" Sources/*.swift~Sources/main.swift Tests/Smoke.swift -o "$scratch/smoke"
if [[ -n "$output" ]]; then
  "$scratch/smoke" --export-reader-fixture Tests/fixtures/ipad-pdf-lines.json "$output"
  exit
fi
GRIDNOTE_DEMO="$PWD/docs/examples/Series circuit.gridnote" "$scratch/smoke" "$scratch"
swiftc -swift-version 5 "${sparkle[@]}" Sources/*.swift~Sources/main.swift Tests/Crash.swift -o "$scratch/crash"
"$scratch/crash" edit "$scratch/crash-session" &
writer=$!
for attempt in {1..80}; do
  [[ -f "$scratch/crash-session/ready" ]] && break
  sleep .1
done
[[ -f "$scratch/crash-session/ready" ]]
kill -KILL "$writer"
wait "$writer" 2>/dev/null || true
"$scratch/crash" verify "$scratch/crash-session"
