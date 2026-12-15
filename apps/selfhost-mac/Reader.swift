import AppKit
import WebKit

struct Site {
  let home: URL

  init?(_ address: String) {
    guard let url = URL(string: address), url.scheme == "https", let host = url.host,
      !host.isEmpty, url.user == nil, url.password == nil, url.query == nil,
      url.fragment == nil, url.path.isEmpty || url.path == "/"
    else { return nil }
    home = url
  }

  func contains(_ url: URL) -> Bool {
    url.scheme == home.scheme && url.host?.lowercased() == home.host?.lowercased()
      && (url.port ?? 443) == (home.port ?? 443) && url.user == nil && url.password == nil
  }

  #if TESTING
    init(loopback: URL) {
      precondition(loopback.host == "127.0.0.1")
      home = loopback
    }
  #endif
}

func label(_ zh: String, _ en: String, _ ja: String) -> String {
  let lang = Locale.preferredLanguages.first ?? "en"
  return lang.hasPrefix("zh") ? zh : lang.hasPrefix("ja") ? ja : en
}

@MainActor
final class Reader: NSObject, NSApplicationDelegate, NSToolbarDelegate, WKNavigationDelegate,
  WKUIDelegate
{
  let site: Site
  let web: WKWebView
  let window = NSWindow(
    contentRect: NSRect(x: 0, y: 0, width: 1340, height: 840),
    styleMask: [.titled, .resizable, .closable, .miniaturizable], backing: .buffered, defer: false)
  private let toolbar = NSToolbar(identifier: "Reader")
  private var retryURL: URL?
  private var signingIn = false
  private let updates = DesktopUpdates()
  private var loginTool: URL? {
    if let app = updates.app {
      return DesktopProfile.load(app)?.loginTool(app, site: site.home)
    }
    return Bundle.main.url(forResource: "Login", withExtension: "sh")
  }
  private let homeTitle = label("阅读器", "Reader", "リーダー")
  private let manageTitle = label("订阅管理", "Subscriptions", "購読管理")
  private let loginTitle = label("快捷登录", "Quick Sign In", "クイックログイン")
  private let reloadTitle = label("重新加载", "Reload", "再読み込み")
  private let backTitle = label("后退", "Back", "戻る")
  private let nextTitle = label("前进", "Forward", "進む")
  private let browserTitle = label("在浏览器中打开", "Open in Browser", "ブラウザで開く")

  init(site: Site, store: WKWebsiteDataStore) {
    self.site = site
    let config = WKWebViewConfiguration()
    config.websiteDataStore = store
    web = WKWebView(frame: .zero, configuration: config)
    super.init()
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    updates.source = { [weak self] in
      guard let self, !self.onLoginPage, let host = self.site.home.host,
        let page = self.web.url, self.site.contains(page)
      else { return nil }
      let cookies = await self.web.configuration.websiteDataStore.httpCookieStore.allCookies()
      guard
        let session = cookies.first(where: {
          $0.name == "ff_session" && $0.domain.lowercased() == host.lowercased()
            && $0.path == "/" && $0.isHTTPOnly && $0.isSecure
        })
      else { return nil }
      return DesktopSource(self.site.home, cookie: "ff_session=" + session.value)
    }
    buildMenu()
    window.title = "Folo Free"
    window.isReleasedWhenClosed = false
    window.minSize = NSSize(width: 1024, height: 600)
    window.center()
    window.setFrameAutosaveName("ReaderWindow")
    toolbar.delegate = self
    toolbar.displayMode = .iconOnly
    window.toolbarStyle = .unifiedCompact
    window.toolbar = toolbar
    web.navigationDelegate = self
    web.uiDelegate = self
    web.allowsBackForwardNavigationGestures = true
    window.contentView = web
    window.makeFirstResponder(web)
    show()
    home()
    if updates.app != nil { updates.showInstallIssueIfNeeded() }
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    show()
    return true
  }

  @objc func show() {
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  @objc func home() { web.load(URLRequest(url: site.home)) }
  @objc func manage() { web.load(URLRequest(url: site.home.appendingPathComponent("manage"))) }
  @objc func back() { web.goBack() }
  @objc func forward() { web.goForward() }
  @objc func reload() {
    if let target = retryURL {
      web.load(URLRequest(url: target))
    } else if web.url == nil {
      home()
    } else {
      web.reload()
    }
  }
  @objc func browser() {
    if let url = web.url, site.contains(url) { NSWorkspace.shared.open(url) }
  }
  @objc func larger() { web.pageZoom = min(2, web.pageZoom + 0.1) }
  @objc func smaller() { web.pageZoom = max(0.6, web.pageZoom - 0.1) }
  @objc func actual() { web.pageZoom = 1 }

  private func buildMenu() {
    let bar = NSMenu()
    func menu(_ title: String) -> NSMenu {
      let m = NSMenu(title: title)
      bar.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = m
      return m
    }
    func add(
      _ m: NSMenu, _ title: String, _ key: String, _ action: Selector, _ target: AnyObject? = nil
    ) {
      m.addItem(withTitle: title, action: action, keyEquivalent: key).target = target
    }
    let app = menu("Folo Free")
    add(
      app, label("关于 Folo Free", "About Folo Free", "Folo Free について"), "",
      #selector(NSApplication.orderFrontStandardAboutPanel(_:)))
    if updates.app != nil {
      add(app, DesktopUpdates.manualTitle, "", #selector(DesktopUpdates.manual), updates)
      let toggle = app.addItem(
        withTitle: DesktopUpdates.autoTitle, action: #selector(DesktopUpdates.toggle(_:)),
        keyEquivalent: "")
      toggle.target = updates
      toggle.state = updates.enabled ? .on : .off
    }
    app.addItem(.separator())
    add(
      app, label("隐藏 Folo Free", "Hide Folo Free", "Folo Free を隠す"), "h",
      #selector(NSApplication.hide(_:)))
    add(
      app, label("退出 Folo Free", "Quit Folo Free", "Folo Free を終了"), "q",
      #selector(NSApplication.terminate(_:)))
    let edit = menu(label("编辑", "Edit", "編集"))
    add(edit, label("撤销", "Undo", "取り消す"), "z", Selector(("undo:")))
    add(edit, label("重做", "Redo", "やり直す"), "Z", Selector(("redo:")))
    edit.addItem(.separator())
    add(edit, label("剪切", "Cut", "カット"), "x", #selector(NSText.cut(_:)))
    add(edit, label("复制", "Copy", "コピー"), "c", #selector(NSText.copy(_:)))
    add(edit, label("粘贴", "Paste", "ペースト"), "v", #selector(NSText.paste(_:)))
    add(edit, label("全选", "Select All", "すべてを選択"), "a", #selector(NSText.selectAll(_:)))
    let view = menu(label("显示", "View", "表示"))
    add(view, homeTitle, "1", #selector(home), self)
    add(view, manageTitle, "2", #selector(manage), self)
    add(view, backTitle, "[", #selector(back), self)
    add(view, nextTitle, "]", #selector(forward), self)
    add(view, reloadTitle, "r", #selector(reload), self)
    add(view, browserTitle, "O", #selector(browser), self)
    view.addItem(.separator())
    add(view, label("放大", "Zoom In", "拡大"), "=", #selector(larger), self)
    add(view, label("缩小", "Zoom Out", "縮小"), "-", #selector(smaller), self)
    add(view, label("实际大小", "Actual Size", "実際のサイズ"), "0", #selector(actual), self)
    let windows = menu(label("窗口", "Window", "ウインドウ"))
    add(windows, homeTitle, "n", #selector(show), self)
    add(windows, label("最小化", "Minimize", "しまう"), "m", #selector(NSWindow.performMiniaturize(_:)))
    add(windows, label("关闭", "Close", "閉じる"), "w", #selector(NSWindow.performClose(_:)))
    NSApp.windowsMenu = windows
    NSApp.mainMenu = bar
  }

  func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    [
      .init("back"), .init("forward"), .flexibleSpace, .init("home"), .init("manage"),
      .init("reload"), .init("browser"),
    ]
  }

  func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    toolbarDefaultItemIdentifiers(toolbar) + [.init("login")]
  }

  func toolbar(
    _ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier,
    willBeInsertedIntoToolbar flag: Bool
  ) -> NSToolbarItem? {
    let spec: (String, String, Selector)
    switch id.rawValue {
    case "home": spec = (homeTitle, "newspaper", #selector(home))
    case "manage": spec = (manageTitle, "list.bullet.rectangle", #selector(manage))
    case "back": spec = (backTitle, "chevron.left", #selector(back))
    case "forward": spec = (nextTitle, "chevron.right", #selector(forward))
    case "reload": spec = (reloadTitle, "arrow.clockwise", #selector(reload))
    case "browser": spec = (browserTitle, "safari", #selector(browser))
    case "login": spec = (loginTitle, "key", #selector(signIn))
    default: return nil
    }
    let item = NSToolbarItem(itemIdentifier: id)
    item.label = spec.0
    item.toolTip = spec.0
    item.target = self
    item.action = spec.2
    item.image = NSImage(systemSymbolName: spec.1, accessibilityDescription: spec.0)
    if id.rawValue == "login" {
      item.view = NSButton(title: loginTitle, image: item.image!, target: self, action: spec.2)
    }
    return item
  }

  private var onLoginPage: Bool {
    guard let url = web.url else { return false }
    return site.contains(url) && url.path == "/login"
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    retryURL = nil
    if onLoginPage { updates.cancel() } else { updates.resume() }
    let id = NSToolbarItem.Identifier("login")
    if let index = toolbar.items.firstIndex(where: { $0.itemIdentifier == id }) {
      if !onLoginPage { toolbar.removeItem(at: index) }
    } else if onLoginPage && loginTool != nil {
      toolbar.insertItem(withItemIdentifier: id, at: 3)
    }
  }

  // An optional, locally packaged helper returns only a short-lived server session.
  @objc func signIn() {
    guard let loginTool, onLoginPage, !signingIn else { return }
    signingIn = true
    let button = toolbar.items.first { $0.itemIdentifier.rawValue == "login" }?.view as? NSButton
    button?.isEnabled = false
    Task {
      defer {
        signingIn = false
        button?.isEnabled = true
      }
      let token = await Task.detached {
        let process = Process()
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = [loginTool.path]
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        process.standardInput = FileHandle.nullDevice
        do { try process.run() } catch { return "" }
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return process.terminationStatus == 0
          ? String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
          : ""
      }.value
      guard onLoginPage else { return }
      guard token.utf8.count == 64, token.allSatisfy({ $0.isHexDigit }),
        let fields = HTTPCookie.cookies(
          withResponseHeaderFields: [
            "Set-Cookie":
              "ff_session=\(token); Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800"
          ], for: site.home
        ).first
      else {
        alert(
          label(
            "快捷登录失败，请检查 SSH 连接或手动登录。", "Check SSH or sign in manually.",
            "SSH 接続を確認するか、手動でログインしてください。"))
        return
      }
      await web.configuration.websiteDataStore.httpCookieStore.setCookie(fields)
      home()
    }
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url else {
      decisionHandler(.cancel)
      return
    }
    if site.contains(url) {
      if url.path == "/subscriptions/export" {
        decisionHandler(.cancel)
        exportSubscriptions()
      } else if action.targetFrame == nil {
        decisionHandler(.cancel)
        web.load(action.request)
      } else {
        decisionHandler(.allow)
      }
      return
    }
    decisionHandler(.cancel)
    if action.navigationType == .linkActivated || action.targetFrame == nil,
      ["https", "http", "mailto"].contains(url.scheme ?? "")
    {
      NSWorkspace.shared.open(url)
    }
  }

  private func exportSubscriptions() {
    guard let url = web.url, site.contains(url) else { return }
    let panel = NSSavePanel()
    panel.nameFieldStringValue = "folo-free.opml"
    panel.beginSheetModal(for: window) { [weak self] result in
      guard let self, result == .OK, let file = panel.url else { return }
      self.web.callAsyncJavaScript(
        """
        const response = await fetch('/subscriptions/export', {redirect:'error'});
        if (!response.ok || !response.headers.get('content-type')?.startsWith('application/xml')) throw Error();
        return await response.text();
        """, arguments: [:], in: nil, in: .defaultClient
      ) { value in
        do {
          guard let xml = try value.get() as? String else { throw CocoaError(.fileReadCorruptFile) }
          try xml.write(to: file, atomically: true, encoding: .utf8)
        } catch {
          self.alert(
            label(
              "导出失败，请检查登录状态及保存位置。", "Check your session and save location.", "ログイン状態と保存先を確認してください。")
          )
        }
      }
    }
  }

  func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void
  ) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = false
    panel.canChooseDirectories = false
    panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
  }

  func webView(
    _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor @Sendable (Bool) -> Void
  ) {
    let dialog = NSAlert()
    dialog.messageText = message
    dialog.addButton(withTitle: label("确认", "Confirm", "確認"))
    dialog.addButton(withTitle: label("取消", "Cancel", "キャンセル")).keyEquivalent = "\u{1b}"
    dialog.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
  }

  private func alert(_ message: String) {
    let dialog = NSAlert()
    dialog.messageText = "Folo Free"
    dialog.informativeText = message
    dialog.beginSheetModal(for: window)
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    failed(error as NSError)
  }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    failed(error as NSError)
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { failed(nil) }

  private func failed(_ error: NSError?) {
    if error?.code == NSURLErrorCancelled
      || error?.domain == "WebKitErrorDomain" && error?.code == 102
    {
      return
    }
    if let url = error?.userInfo[NSURLErrorFailingURLErrorKey] as? URL, site.contains(url) {
      retryURL = url
    } else {
      retryURL = site.home
    }
    guard window.attachedSheet == nil else { return }
    let dialog = NSAlert()
    dialog.messageText = label("无法打开阅读器", "Reader unavailable", "リーダーを開けません")
    dialog.informativeText = label(
      "请检查网络和服务器连接。", "Check your network and server connection.", "ネットワークとサーバー接続を確認してください。")
    dialog.addButton(withTitle: label("重试", "Retry", "再試行"))
    dialog.addButton(withTitle: label("取消", "Cancel", "キャンセル"))
    dialog.beginSheetModal(for: window) { [weak self] response in
      if response == .alertFirstButtonReturn { self?.reload() }
    }
  }
}
