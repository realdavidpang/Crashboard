#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
destination="${1:-dist}"
mkdir -p "$destination"
destination="$(cd "$destination" && pwd)"
stage="$(mktemp -d "$destination/.crashboard-build.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
cache="${TMPDIR:-/tmp}/crashboard-module-cache"
arch="${CRASHBOARD_ARCH:-$(uname -m)}"
case "$arch" in
    arm64|x86_64) ;;
    *) printf 'Unsupported architecture: %s\n' "$arch" >&2; exit 1 ;;
esac
app="$stage/Crashboard.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$cache"
cp -R Web "$app/Contents/Resources/"
cp Info.plist "$app/Contents/"
xcrun swiftc -module-cache-path "$cache" -O -target "$arch-apple-macos13.3" Crashboard.swift -o "$app/Contents/MacOS/Crashboard"
xcrun swift -module-cache-path "$cache" Icon.swift "$app/Contents/Resources/Crashboard.icns"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
if [[ -d "$destination/Crashboard.app" ]]; then
    mv "$destination/Crashboard.app" "$stage/Previous.app"
fi
if ! mv "$app" "$destination/Crashboard.app"; then
    if [[ -d "$stage/Previous.app" ]]; then mv "$stage/Previous.app" "$destination/Crashboard.app"; fi
    exit 1
fi
printf '%s\n' "$destination/Crashboard.app"
