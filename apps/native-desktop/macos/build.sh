#!/bin/bash
set -euo pipefail
out="$1"
cd "$(dirname "$0")"
app="$out/Folo Free QA.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp ../../desktop/resources/icon-staging.icns "$app/Contents/Resources/AppIcon.icns"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>FoloQA</string>
<key>CFBundleIdentifier</key><string>dev.jaxrene.folo.desktop.qa</string>
<key>CFBundleName</key><string>Folo Free QA</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.2.0</string>
<key>CFBundleVersion</key><string>3</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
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
xcrun lipo -create "$out/arm64" "$out/x86_64" -output "$app/Contents/MacOS/FoloQA"
xcrun lipo "$app/Contents/MacOS/FoloQA" -verify_arch arm64 x86_64
codesign --force --sign - "$app"
codesign --verify --strict "$app"
cd "$out"
ditto -c -k --keepParent "$app" FoloQA-macos.zip
shasum -a 256 FoloQA-macos.zip > FoloQA-macos.zip.sha256
shasum -a 256 -c FoloQA-macos.zip.sha256
