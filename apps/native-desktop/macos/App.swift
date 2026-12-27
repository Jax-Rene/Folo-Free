import AppKit
import SwiftUI

@main
struct FoloDesktop: App {
  @StateObject private var settings: ReaderSettings
  @StateObject private var store: AppStore
  @StateObject private var updates = DesktopUpdates()

  init() {
    let readerSettings = ReaderSettings()
    _settings = StateObject(wrappedValue: readerSettings)
    _store = StateObject(wrappedValue: AppStore(settings: readerSettings))
  }

  var body: some Scene {
    Window("Folo Free", id: "reader") {
      RootView(store: store, settings: settings, updates: updates)
        .frame(minWidth: 900, minHeight: 560)
        .tint(.orange)
        .preferredColorScheme(settings.appearance.colorScheme)
    }
    .defaultSize(width: 1360, height: 860)
    .commands {
      CommandGroup(after: .appInfo) {
        if updates.availableSignedVersion != nil {
          Button(DesktopUpdates.restartTitle) { updates.installSignedUpdateNow() }
        }
        Button(DesktopUpdates.manualTitle) { updates.manual() }
          .disabled(updates.checking)
        Toggle(
          DesktopUpdates.autoTitle,
          isOn: Binding(get: { updates.enabled }, set: { updates.setEnabled($0) }))
      }

      CommandMenu("订阅") {
        Button("添加订阅…") {
          store.showingAddSubscription = true
        }
        .keyboardShortcut("n", modifiers: .command)
        .disabled(!store.signedIn)

        Button("刷新订阅源") {
          let target = if case .feed(let id) = store.selection { id } else { nil as String? }
          Task { await store.refreshRemoteFeeds(feedId: target) }
        }
        .keyboardShortcut("r", modifiers: .command)
        .disabled(!store.signedIn || store.isRefreshing)

        Divider()

        Toggle("仅显示未读", isOn: $settings.showUnreadOnly)
          .keyboardShortcut("u", modifiers: .command)
          .disabled(!store.signedIn)

        Button("全部标为已读") {
          Task { await store.markAllRead() }
        }
        .keyboardShortcut("a", modifiers: [.command, .shift])
        .disabled(!store.signedIn || store.selection == .starred)
      }

      CommandMenu("文章") {
        Button("下一篇") {
          store.selectNextEntry()
        }
        .keyboardShortcut(.downArrow, modifiers: [.command, .option])
        .disabled(!store.signedIn)

        Button("上一篇") {
          store.selectPreviousEntry()
        }
        .keyboardShortcut(.upArrow, modifiers: [.command, .option])
        .disabled(!store.signedIn)

        Divider()

        Button("切换已读/未读") {
          if let id = store.selectedEntryId { store.toggleRead(id) }
        }
        .keyboardShortcut("m", modifiers: [.command, .shift])
        .disabled(store.selectedEntryId == nil)

        Button("切换收藏") {
          if let id = store.selectedEntryId { store.toggleStarred(id) }
        }
        .keyboardShortcut("f", modifiers: [.command, .shift])
        .disabled(store.selectedEntryId == nil)

        Button("在浏览器中打开") {
          store.openCurrentInBrowser()
        }
        .keyboardShortcut("o", modifiers: [.command, .shift])
        .disabled(store.currentRow?.entries.url == nil)

        Divider()

        Button("AI 摘要") {
          store.toggleSummary()
        }
        .keyboardShortcut("s", modifiers: [.command, .shift])
        .disabled(store.selectedEntryId == nil)

        Button("AI 对照翻译") {
          store.toggleTranslation()
        }
        .keyboardShortcut("t", modifiers: [.command, .shift])
        .disabled(store.selectedEntryId == nil)
      }

      CommandMenu("排版") {
        Button("增大字号") { settings.increaseFontSize() }
          .keyboardShortcut("=", modifiers: .command)
        Button("减小字号") { settings.decreaseFontSize() }
          .keyboardShortcut("-", modifiers: .command)
        Button("默认字号") { settings.resetFontSize() }
          .keyboardShortcut("0", modifiers: .command)

        Divider()

        ForEach(Array(ReaderWidthPreset.allCases.enumerated()), id: \.element.id) { index, preset in
          Button("宽度：\(preset.title)") {
            settings.widthPreset = preset
          }
          .keyboardShortcut(KeyEquivalent(Character(String(index + 1))), modifiers: .command)
        }
      }
    }

    Settings {
      AppSettingsView(store: store, settings: settings, updates: updates)
        .tint(.orange)
        .preferredColorScheme(settings.appearance.colorScheme)
    }
  }
}

struct RootView: View {
  @ObservedObject var store: AppStore
  @ObservedObject var settings: ReaderSettings
  @ObservedObject var updates: DesktopUpdates

  @State private var columnVisibility: NavigationSplitViewVisibility = .all
  @State private var keyMonitor: Any?
  @State private var dismissedBannerKey: String?

  var body: some View {
    ZStack(alignment: .bottom) {
      if store.isRestoring {
        VStack(spacing: 12) {
          ProgressView()
          Text("正在连接 Folo Free…")
            .foregroundStyle(.secondary)
        }
      } else if store.signedIn {
        NavigationSplitView(columnVisibility: $columnVisibility) {
          SidebarView(store: store)
        } content: {
          EntryListView(store: store, settings: settings)
        } detail: {
          ArticleRendererView(store: store, settings: settings)
        }
        .navigationSplitViewStyle(.balanced)
        .onChange(of: store.selection) { _, _ in
          store.loadEntries(reset: true)
        }
        .onChange(of: settings.showUnreadOnly) { _, _ in
          if store.selection != .unread && store.selection != .starred {
            store.loadEntries(reset: true)
          }
        }
        .onChange(of: store.selectedEntryId) { _, newValue in
          store.selectEntry(newValue)
        }
        .sheet(isPresented: $store.showingAddSubscription) {
          AddSubscriptionSheet(store: store)
        }
        .sheet(item: $store.editingFeed) { feed in
          EditSubscriptionSheet(feed: feed, store: store)
        }
        .sheet(item: $store.lightboxImage) { item in
          ImageLightboxSheet(item: item)
        }
      } else {
        LoginView(store: store)
      }

      VStack(spacing: 8) {
        if store.signedIn, let signedVersion = updates.availableSignedVersion,
          dismissedBannerKey != "signed:\(signedVersion)"
        {
          HStack(spacing: 10) {
            Image(systemName: "arrow.down.circle.fill")
              .foregroundStyle(.orange)
            Text("已验证新版本 Folo Free \(signedVersion)")
              .font(.subheadline.weight(.medium))
            Button(DesktopUpdates.restartTitle) {
              updates.installSignedUpdateNow()
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            Button {
              dismissedBannerKey = "signed:\(signedVersion)"
            } label: {
              Image(systemName: "xmark")
                .font(.caption.weight(.semibold))
            }
            .buttonStyle(.plain)
            .foregroundStyle(.secondary)
          }
          .padding(.horizontal, 14)
          .padding(.vertical, 8)
          .background(.regularMaterial, in: Capsule())
          .shadow(color: .black.opacity(0.14), radius: 8, y: 3)
          .transition(.move(edge: .bottom).combined(with: .opacity))
        } else if store.signedIn, let release = updates.availableGitHubRelease,
          dismissedBannerKey != "github:\(release.tag)"
        {
          HStack(spacing: 10) {
            Image(systemName: "arrow.down.circle.fill")
              .foregroundStyle(.orange)
            Text("发现新版本 Folo Free \(release.tag)")
              .font(.subheadline.weight(.medium))
            Button("前往下载") {
              updates.openGitHubDownload()
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            Button {
              dismissedBannerKey = "github:\(release.tag)"
            } label: {
              Image(systemName: "xmark")
                .font(.caption.weight(.semibold))
            }
            .buttonStyle(.plain)
            .foregroundStyle(.secondary)
          }
          .padding(.horizontal, 14)
          .padding(.vertical, 8)
          .background(.regularMaterial, in: Capsule())
          .shadow(color: .black.opacity(0.14), radius: 8, y: 3)
          .transition(.move(edge: .bottom).combined(with: .opacity))
        }

        if !store.bannerMessage.isEmpty {
          Text(store.bannerMessage)
            .font(.subheadline.weight(.medium))
            .padding(.horizontal, 16)
            .padding(.vertical, 9)
            .background(.regularMaterial, in: Capsule())
            .shadow(color: .black.opacity(0.12), radius: 8, y: 3)
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
      }
      .padding(.bottom, 18)
    }
    .animation(.easeInOut(duration: 0.2), value: store.bannerMessage)
    .animation(.easeInOut(duration: 0.2), value: updates.availableGitHubRelease?.tag)
    .animation(.easeInOut(duration: 0.2), value: updates.availableSignedVersion)
    .onAppear {
      store.updates = updates
      updates.source = { [weak client = store.client] in client?.updateSource }
      if updates.app != nil { updates.showInstallIssueIfNeeded() }
      installKeyMonitor()
      Task { await store.restore() }
    }
    .onDisappear {
      removeKeyMonitor()
    }
  }

  private func installKeyMonitor() {
    removeKeyMonitor()
    keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
      guard store.signedIn,
        let keyWindow = NSApp.keyWindow,
        event.window === keyWindow,
        keyWindow.attachedSheet == nil,
        !(keyWindow.firstResponder is NSTextView),
        event.modifierFlags.intersection([.command, .option, .control]).isEmpty,
        let key = event.charactersIgnoringModifiers
      else {
        return event
      }
      switch key {
      case "j":
        store.selectNextEntry()
        return nil
      case "k":
        store.selectPreviousEntry()
        return nil
      case "m":
        if let id = store.selectedEntryId { store.toggleRead(id) }
        return nil
      case "s":
        if let id = store.selectedEntryId { store.toggleStarred(id) }
        return nil
      case "o":
        store.openCurrentInBrowser()
        return nil
      default:
        return event
      }
    }
  }

  private func removeKeyMonitor() {
    if let monitor = keyMonitor {
      NSEvent.removeMonitor(monitor)
      keyMonitor = nil
    }
  }
}

private struct LoginView: View {
  @ObservedObject var store: AppStore
  @State private var password = ""

  var body: some View {
    VStack(spacing: 18) {
      Image(systemName: "newspaper.fill")
        .font(.system(size: 44))
        .foregroundStyle(.orange)

      VStack(spacing: 4) {
        Text("Folo Free")
          .font(.largeTitle.bold())
        Text("原生 macOS 阅读器")
          .font(.subheadline)
          .foregroundStyle(.secondary)
      }

      VStack(spacing: 12) {
        TextField("HTTPS 服务地址（例如 https://reader.example.com）", text: $store.addressInput)
        SecureField("阅读密码", text: $password)
      }
      .textFieldStyle(.roundedBorder)
      .controlSize(.large)

      if !store.errorMessage.isEmpty {
        Text(store.errorMessage)
          .font(.callout)
          .foregroundStyle(.red)
          .multilineTextAlignment(.center)
      }

      Button {
        let secret = password
        password = ""
        Task { await store.login(address: store.addressInput, password: secret) }
      } label: {
        if store.isAuthenticating {
          HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text("登录中…")
          }
          .frame(maxWidth: .infinity)
        } else {
          Text("登录")
            .frame(maxWidth: .infinity)
        }
      }
      .buttonStyle(.borderedProminent)
      .controlSize(.large)
      .keyboardShortcut(.defaultAction)
      .disabled(
        store.isAuthenticating
          || store.addressInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          || password.isEmpty)
    }
    .frame(width: 360)
    .padding(36)
  }
}
