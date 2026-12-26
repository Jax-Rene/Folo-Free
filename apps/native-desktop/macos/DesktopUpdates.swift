import AppKit
import Combine
import Foundation

private final class NoUpdateRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) { completionHandler(nil) }
}

struct GitHubReleaseAsset: Decodable, Equatable, Sendable {
  let name: String
  let size: Int
  let url: String
}

struct GitHubReleaseAssets: Decodable, Equatable, Sendable {
  let android: GitHubReleaseAsset?
  let macos: GitHubReleaseAsset?
}

struct GitHubReleaseInfo: Decodable, Equatable, Sendable {
  let tag: String
  let version: String
  let name: String
  let url: String
  let publishedAt: String?
  let notes: String
  let assets: GitHubReleaseAssets

  var safeDownloadURL: URL? {
    if let mac = assets.macos?.url, mac.hasPrefix("https://github.com/"), let url = URL(string: mac)
    {
      return url
    }
    guard url.hasPrefix("https://github.com/") else { return nil }
    return URL(string: url)
  }

  var safeReleasePageURL: URL? {
    guard url.hasPrefix("https://github.com/") else { return nil }
    return URL(string: url)
  }
}

private struct UpdateInfoPayload: Decodable {
  let github: GitHubReleaseInfo?
}

func compareNumericVersion(_ a: String, _ b: String) -> Int {
  func parts(_ value: String) -> [Int]? {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    let stripped = trimmed.hasPrefix("v") || trimmed.hasPrefix("V") ? String(trimmed.dropFirst()) : trimmed
    let segs = stripped.split(separator: ".")
    guard segs.count == 3 else { return nil }
    var nums: [Int] = []
    for seg in segs {
      guard let n = Int(seg), n >= 0 else { return nil }
      nums.append(n)
    }
    return nums
  }
  guard let lhs = parts(a), let rhs = parts(b) else { return 0 }
  for i in 0..<3 where lhs[i] != rhs[i] {
    return lhs[i] > rhs[i] ? 1 : -1
  }
  return 0
}

struct DesktopSource: Equatable, Sendable {
  let origin: URL
  let cookie: String

  init?(_ origin: URL, cookie: String) {
    guard origin.scheme == "https", origin.host != nil,
      origin.user == nil, origin.password == nil, origin.query == nil, origin.fragment == nil,
      origin.path.isEmpty || origin.path == "/",
      cookie.wholeMatch(of: /ff_session=[a-f0-9]{64}/) != nil
    else { return nil }
    self.origin = origin
    self.cookie = cookie
  }

  private func makeSession() -> URLSession {
    let config = URLSessionConfiguration.ephemeral
    config.urlCredentialStorage = nil
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCache = nil
    config.timeoutIntervalForRequest = 30
    config.timeoutIntervalForResource = 45 * 60
    return URLSession(configuration: config, delegate: NoUpdateRedirect(), delegateQueue: nil)
  }

  func check(_ app: UpdateIdentity) async throws -> MacUpdate? {
    let client = makeSession()
    defer { client.invalidateAndCancel() }
    let root = origin.appending(path: "local/desktop-updates/" + app.channel)
    func get(_ name: String, size: Int? = nil) async throws -> Data {
      let url = root.appending(path: name)
      var request = URLRequest(url: url)
      request.setValue(cookie, forHTTPHeaderField: "Cookie")
      request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
      let (body, res) = try await client.bytes(for: request)
      guard let response = res as? HTTPURLResponse else { throw DesktopIssue.network }
      if response.statusCode == 401 { throw DesktopIssue.signIn }
      let count = Int(response.expectedContentLength)
      guard response.statusCode == 200, response.url == url, count > 0,
        size.map({ count == $0 }) ?? (count <= 4096)
      else { throw DesktopIssue.network }
      var data = Data(capacity: count)
      for try await byte in body {
        guard data.count < count else { throw DesktopIssue.invalid }
        data.append(byte)
      }
      guard data.count == count else { throw DesktopIssue.invalid }
      return data
    }
    let manifest = try await get("latest.json")
    let release = try JSONDecoder().decode(DesktopRelease.self, from: manifest)
    try release.validate(app)
    guard release.build > app.build else { return nil }
    let package = try await get(release.sha256 + ".zip", size: release.size)
    try release.verify(package, for: app)
    return MacUpdate(release: release, archive: package)
  }

  func checkGitHubRelease(force: Bool) async throws -> GitHubReleaseInfo? {
    let client = makeSession()
    defer { client.invalidateAndCancel() }
    var components = URLComponents(
      url: origin.appending(path: "local/update-info"), resolvingAgainstBaseURL: false)
    if force {
      components?.queryItems = [URLQueryItem(name: "force", value: "1")]
    }
    guard let url = components?.url else { return nil }
    var request = URLRequest(url: url)
    request.setValue(origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")), forHTTPHeaderField: "Origin")
    request.setValue(cookie, forHTTPHeaderField: "Cookie")
    request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
    let (body, res) = try await client.bytes(for: request)
    guard let response = res as? HTTPURLResponse else { throw DesktopIssue.network }
    if response.statusCode == 401 { throw DesktopIssue.signIn }
    guard response.statusCode == 200 else { return nil }
    var data = Data()
    for try await byte in body {
      guard data.count < 32_768 else { return nil }
      data.append(byte)
    }
    let payload = try JSONDecoder().decode(UpdateInfoPayload.self, from: data)
    guard let gh = payload.github, gh.safeReleasePageURL != nil else { return nil }
    return gh
  }
}

func updateTitle(_ zh: String, _ en: String, _ ja: String) -> String {
  let language = Locale.preferredLanguages.first ?? "en"
  return language.hasPrefix("zh") ? zh : language.hasPrefix("ja") ? ja : en
}

@MainActor
final class DesktopUpdates: NSObject, ObservableObject {
  static let autoTitle = updateTitle("自动更新", "Automatic Updates", "自動アップデート")
  static let manualTitle = updateTitle("检查更新…", "Check for Updates…", "アップデートを確認…")
  let app = UpdateIdentity()
  let currentVersion: String =
    (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "0.0.0"
  var source: @MainActor () async -> DesktopSource? = { nil }
  private let defaults = UserDefaults.standard
  private var task: Task<Void, Never>?
  private var pending: MacUpdate?
  private var automaticInstall = true
  private var lastCheck: Date?
  private let autoIntervalSeconds: TimeInterval = 1800
  private let dismissedGitHubTagKey = "DismissedGitHubReleaseTag"
  @Published private(set) var enabled = !UserDefaults.standard.bool(forKey: "DisableReaderUpdates")
  @Published private(set) var checking = false
  @Published private(set) var availableGitHubRelease: GitHubReleaseInfo?
  @Published private(set) var availableSignedVersion: String?

  override init() {
    super.init()
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(resume), name: NSApplication.didBecomeActiveNotification,
      object: nil)
    center.addObserver(
      self, selector: #selector(quit), name: NSApplication.willTerminateNotification, object: nil)
    let timer = Timer.scheduledTimer(
      timeInterval: 900, target: self, selector: #selector(resume), userInfo: nil, repeats: true)
    timer.tolerance = 60
  }

  func setEnabled(_ value: Bool) {
    enabled = value
    defaults.set(!value, forKey: "DisableReaderUpdates")
    if value {
      lastCheck = nil
      resume()
    } else {
      cancel()
    }
  }

  func cancel() {
    task?.cancel()
    pending = nil
    lastCheck = nil
    availableSignedVersion = nil
    availableGitHubRelease = nil
  }

  @objc func toggle(_ item: NSMenuItem) {
    setEnabled(!enabled)
    item.state = enabled ? .on : .off
  }

  @objc func openGitHubDownload() {
    guard let url = availableGitHubRelease?.safeDownloadURL else { return }
    NSWorkspace.shared.open(url)
  }

  func installSignedUpdateNow() {
    guard pending != nil else { return }
    NSApp.terminate(nil)
  }

  private func message(_ text: String, ready: Bool = false) {
    let alert = NSAlert()
    alert.messageText = "Folo Free"
    alert.informativeText = text
    if ready {
      alert.addButton(withTitle: updateTitle("退出并更新", "Quit and Update", "終了して更新"))
      alert.addButton(withTitle: updateTitle("稍后", "Later", "あとで"))
    }
    let answer = alert.runModal()
    if ready && answer == .alertFirstButtonReturn { NSApp.terminate(nil) }
  }

  private func promptGitHubRelease(_ release: GitHubReleaseInfo) {
    let alert = NSAlert()
    alert.messageText = updateTitle(
      "发现新版本 Folo Free \(release.tag)",
      "Folo Free \(release.tag) is available",
      "新しいバージョン Folo Free \(release.tag) があります")
    let fallback = updateTitle(
      "GitHub 已发布新版本 \(release.tag)（当前版本 \(currentVersion)），可前往下载更新。",
      "A new release \(release.tag) is available on GitHub (current: \(currentVersion)).",
      "GitHub で新しいリリース \(release.tag)（現在: \(currentVersion)）が公開されています。")
    alert.informativeText = release.notes.isEmpty ? fallback : "\(fallback)\n\n\(release.notes)"
    alert.addButton(withTitle: updateTitle("前往下载", "Download Update", "ダウンロード"))
    alert.addButton(withTitle: updateTitle("稍后", "Later", "あとで"))
    if alert.runModal() == .alertFirstButtonReturn, let url = release.safeDownloadURL {
      NSWorkspace.shared.open(url)
    }
  }

  @objc func resume() { check(manual: false) }
  @objc func manual() { check(manual: true) }

  func check(manual: Bool) {
    if manual && checking {
      message(
        updateTitle(
          "正在检查或下载更新。", "An update check is in progress.", "アップデートを確認中です。"))
      return
    }
    guard !checking, manual || enabled else { return }
    if !manual {
      if let lastCheck, (0..<autoIntervalSeconds).contains(Date().timeIntervalSince(lastCheck)) {
        return
      }
      if pending != nil { return }
    }
    checking = true
    task = Task {
      defer {
        checking = false
        task = nil
      }
      do {
        guard let client = await source() else { throw DesktopIssue.signIn }
        try Task.checkCancellation()

        // 1) Prefer the signed self-hosted direct-update channel when configured.
        var signedError: Error?
        if let app {
          do {
            if let update = try await client.check(app) {
              guard await source() == client, !Task.isCancelled, manual || enabled else { return }
              lastCheck = Date()
              pending = update
              automaticInstall = enabled
              availableSignedVersion = update.release.version
              availableGitHubRelease = nil
              if manual {
                let name = update.release.version
                let detail =
                  enabled
                  ? updateTitle(
                    "已验证 \(name)，将在退出时安装。", "\(name) is verified and will install on quit.",
                    "\(name) を確認しました。終了時に更新します。")
                  : updateTitle(
                    "已验证 \(name)。退出并更新？", "\(name) is verified. Quit and install?",
                    "\(name) に更新して終了しますか？")
                message(detail, ready: true)
                if !enabled {
                  pending = nil
                  availableSignedVersion = nil
                }
              }
              return
            }
          } catch DesktopIssue.signIn {
            throw DesktopIssue.signIn
          } catch {
            signedError = error
          }
        }

        // 2) Fall back to GitHub Releases proxied through the self-hosted server.
        let github = try await client.checkGitHubRelease(force: manual)
        guard await source() == client, !Task.isCancelled, manual || enabled else { return }
        lastCheck = Date()
        pending = nil
        availableSignedVersion = nil

        if let github, compareNumericVersion(github.version, currentVersion) > 0 {
          availableGitHubRelease = github
          if manual {
            promptGitHubRelease(github)
          } else if defaults.string(forKey: dismissedGitHubTagKey) != github.tag {
            defaults.set(github.tag, forKey: dismissedGitHubTagKey)
            promptGitHubRelease(github)
          }
          return
        }

        availableGitHubRelease = nil
        if let signedError, github == nil {
          throw signedError
        }
        if manual {
          message(
            updateTitle("已是最新版本 ", "You have the latest version ", "最新バージョンです ")
              + currentVersion)
        }
      } catch {
        guard !Task.isCancelled, manual else { return }
        if case DesktopIssue.signIn = error {
          message(
            updateTitle(
              "请先登录阅读器。", "Sign in to the reader first.", "先にログインしてください。"))
        } else {
          message(
            updateTitle(
              "无法获取或验证更新，当前版本可以继续使用。",
              "Could not verify the update. You can keep using this version.",
              "アップデートを確認できません。現在のバージョンを引き続き利用できます。"))
        }
      }
    }
  }

  @objc private func quit() {
    task?.cancel()
    guard let app, let pending, enabled || !automaticInstall else { return }
    do {
      try pending.install(app)
      defaults.removeObject(forKey: "ReaderUpdateIssue")
    } catch {
      defaults.set(true, forKey: "ReaderUpdateIssue")
    }
  }

  func showInstallIssueIfNeeded() {
    guard app != nil, defaults.bool(forKey: "ReaderUpdateIssue") else { return }
    defaults.removeObject(forKey: "ReaderUpdateIssue")
    message(
      updateTitle(
        "上次未能安装更新。请确认应用位于可写的应用程序文件夹，再检查更新。",
        "The last update could not be installed. Move the app to a writable Applications folder and check again.",
        "更新できませんでした。書き込み可能なアプリケーションフォルダに移動し、再度確認してください。"))
  }
}
