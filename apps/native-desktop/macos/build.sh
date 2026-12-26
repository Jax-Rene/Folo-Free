#!/bin/bash
set -euo pipefail
out="$1"
cd "$(dirname "$0")"
app="$out/Folo Free.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp ../../desktop/resources/icon.icns "$app/Contents/Resources/Folo.icns"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>FoloFree</string>
<key>CFBundleIdentifier</key><string>io.github.folo-free.reader</string>
<key>CFBundleName</key><string>Folo Free</string>
<key>CFBundleDisplayName</key><string>Folo Free</string>
<key>CFBundleIconFile</key><string>Folo</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.1.1</string>
<key>CFBundleVersion</key><string>5</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSPrincipalClass</key><string>NSApplication</string>
<key>NSHighResolutionCapable</key><true/>
<key>CFBundleLocalizations</key>
<array><string>en</string><string>zh-Hans</string><string>ja</string></array>
</dict></plist>
PLIST
if [[ -n "${FOLO_DESKTOP_PUBLIC_KEY:-}" ]]; then
  plutil -insert FoloUpdatePublicKey -string "$FOLO_DESKTOP_PUBLIC_KEY" "$app/Contents/Info.plist"
fi
plutil -lint "$app/Contents/Info.plist"
sources=(
  Reader.swift
  HTMLDocument.swift
  Preferences.swift
  ImageLoader.swift
  Store.swift
  ArticleRendererView.swift
  SidebarView.swift
  EntryListView.swift
  SubscriptionSheets.swift
  SettingsView.swift
  DesktopRelease.swift
  DesktopUpdates.swift
  App.swift
)
for arch in arm64 x86_64; do
  xcrun swiftc -O -warnings-as-errors -enable-bare-slash-regex -target "$arch-apple-macos14" "${sources[@]}" -o "$out/$arch"
done
xcrun lipo -create "$out/arm64" "$out/x86_64" -output "$app/Contents/MacOS/FoloFree"
xcrun lipo "$app/Contents/MacOS/FoloFree" -verify_arch arm64
xcrun lipo "$app/Contents/MacOS/FoloFree" -verify_arch x86_64
codesign --force --sign - "$app"
codesign --verify --strict --deep --all-architectures "$app"
cd "$out"
ditto -c -k --keepParent "$app" Folo-Free-macOS.zip
shasum -a 256 Folo-Free-macOS.zip > Folo-Free-macOS.zip.sha256
shasum -a 256 -c Folo-Free-macOS.zip.sha256
