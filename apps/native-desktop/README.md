# Native desktop QA

See [signed desktop updates](UPDATES.md) for the optional automatic updater, deployment and replacement tests.

SwiftUI (macOS 14+, Intel and Apple Silicon) and WPF (.NET 10, Windows x64)
clients for the self-hosted reader. These are separate from the existing web,
Electron and Android clients. Use a disposable HTTPS service and its reader
password. The address must be an origin without a path. The client opens its
own web API session and stores the origin and cookie in Keychain or via DPAPI.
Sign out while online to revoke the session on the server.

## Clients

- **macOS (SwiftUI, macOS 14+, Apple Silicon & Intel)**: Official `Folo Free.app` / `Folo-Free-macOS.zip` release (`io.github.folo-free.reader`, channel `macos-reader`). Pure SwiftUI native reader (zero WebKit / zero WebView) featuring a 3-column `NavigationSplitView`, pure-Swift HTML renderer (`HTMLDocument.swift`) with authenticated `/media/` image loading & lightbox preview, code blocks, tables, blockquotes, nested lists, inline links/formatting, **direct drag-to-resize reading width** (440–1600 pt, double-click edge to reset) plus 4 presets (`⌘1`–`⌘4`), typography/theme settings, AI summary & bilingual translation (Gemini / DeepSeek switching), subscription CRUD + OPML import/export, and keyboard shortcuts (`J/K`, `M`, `S`, `O`, `⌘N`, `⌘R`, `⌘U`, `⇧⌘A`, `⇧⌘S`, `⇧⌘T`).
- **Windows (WPF, .NET 10, Windows x64)**: Minimal baseline listing up to 100 recent entries plus timestamp ties, downloading the full body as plain text and marking it read on open. Images, rich formatting, older pages and subscription editing are outside the Windows baseline.

## Reproduce

Use Node 24, OpenSSL 3 and a disposable OS user. Run these from the repo root.

```sh
npm ci --prefix selfhost --ignore-scripts
npm --prefix selfhost run typecheck
npm --prefix selfhost test
```

On macOS with Xcode command line tools and an unlocked keychain:

```sh
out=$(mktemp -d)
xcrun swiftc -warnings-as-errors -enable-bare-slash-regex apps/native-desktop/macos/{HTMLDocument,Tests}.swift -o "$out/html-tests"
"$out/html-tests"
xcrun swiftc -warnings-as-errors -enable-bare-slash-regex -D FIXTURE apps/native-desktop/macos/{Reader,Fixture}.swift -o "$out/fixture"
node selfhost/test/native-desktop.mjs "$out/fixture"
xcrun swiftc -warnings-as-errors -enable-bare-slash-regex -D FIXTURE apps/native-desktop/macos/{Reader,HTMLDocument,FullFixture}.swift -o "$out/full-fixture"
node apps/native-desktop/tests/native-full.mjs "$out/full-fixture"
bash apps/native-desktop/macos/build.sh "$out"
```

On Windows with the .NET 10 SDK:

```powershell
dotnet build apps/native-desktop/windows -c Debug
node selfhost/test/native-desktop.mjs apps/native-desktop/windows/bin/Debug/net10.0-windows/FoloQA.exe
dotnet publish apps/native-desktop/windows -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true
```

The regression starts an in-memory server, synthetic feed and separate web API
session. Three processes exercise login, restore and logout persistence. Only
fixture builds accept the generated loopback certificate. Packaged QA apps use
normal OS trust. CI checks package startup separately. Manual GUI testing and
distribution signing remain pending. QA archives expire after seven days.
