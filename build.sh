#!/bin/zsh
set -euo pipefail
cd "${0:A:h}"
destination="${1:-$PWD/build}"
mkdir -p "$destination"
destination="${destination:A}"
build_tmp="$(mktemp -d "$destination/.gridnote-build.XXXXXXXX")"
trap 'rm -rf "$build_tmp"' EXIT
bundle="$build_tmp/Gridnote.app"
mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources" "$build_tmp/Gridnote.iconset"
python3 scripts/native_pdf_resources.py "$bundle/Contents/Resources"
cp web/{reference.html,reference.css,reference.js} "$bundle/Contents/Resources/"
cp web/guide.html "$bundle/Contents/Resources/"
mkdir -p "$bundle/Contents/Resources/assets"
cp web/assets/{icon-192.png,writer-grain.bin} "$bundle/Contents/Resources/assets/"
cp web/{launcher.html,launcher.css,launcher.js} "$bundle/Contents/Resources/"
cp web/solver.js "$bundle/Contents/Resources/solver.js"
cp scripts/Info.plist "$bundle/Contents/Info.plist"
arch="${GRIDNOTE_ARCH:-$(uname -m)}"
case "$arch" in arm64|x86_64) ;; *) echo "Unsupported Mac architecture" >&2; exit 1 ;; esac
go_arch="$arch"
[[ "$go_arch" == x86_64 ]] && go_arch=amd64
(cd Desktop && GOOS=darwin GOARCH="$go_arch" CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o "$bundle/Contents/MacOS/GridnoteChatGPT" ./chatgpt)
python3 scripts/account_notices.py "$bundle/Contents/Resources/licenses"
codesign --force --sign - "$bundle/Contents/MacOS/GridnoteChatGPT"
python3 scripts/sparkle.py "$build_tmp/sparkle"
mkdir -p "$bundle/Contents/Frameworks"
ditto "$build_tmp/sparkle/Sparkle.framework" "$bundle/Contents/Frameworks/Sparkle.framework"
cp "$build_tmp/sparkle/LICENSE" "$bundle/Contents/Resources/licenses/Sparkle.txt"
/usr/bin/plutil -replace SUFeedURL -string "https://github.com/Kam1kaze00/Gridnote/releases/latest/download/mac-${arch}.xml" "$bundle/Contents/Info.plist"
swiftc -swift-version 5 -F "$bundle/Contents/Frameworks" -Xlinker -rpath -Xlinker '@executable_path/../Frameworks' -O -target "${arch}-apple-macos13.0" Sources/*.swift -o "$bundle/Contents/MacOS/Gridnote"
swiftc Sources/Chrome.swift scripts/Icon.swift -o "$build_tmp/icon"
"$build_tmp/icon" "$build_tmp/Gridnote.iconset"
iconutil -c icns "$build_tmp/Gridnote.iconset" -o "$bundle/Contents/Resources/Gridnote.icns"
codesign --force --sign - "$bundle"
codesign --verify --strict "$bundle"
# Replace the bundle as a unit so upgrades also remove retired resources.
python3 - "$bundle" "$destination/Gridnote.app" <<'PYTHON'
import ctypes
import os
import plistlib
import sys
from pathlib import Path

built, target = map(Path, sys.argv[1:])
if target.is_symlink():
    raise SystemExit("Choose a build folder without a linked Gridnote.app.")
if target.exists():
    with (target / "Contents/Info.plist").open("rb") as info:
        if plistlib.load(info).get("CFBundleIdentifier") != "app.gridnote.notebook.mac":
            raise SystemExit("The existing bundle is not Gridnote.")
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renamex_np(os.fsencode(built), os.fsencode(target), 2):  # RENAME_SWAP
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))
else:
    built.rename(target)
PYTHON
