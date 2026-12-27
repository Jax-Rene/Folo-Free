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
    guard let endpoints = GitHubSignedUpdates.endpoints(for: self) else { return nil }
    if let mac = assets.macos, let url = URL(string: mac.url) {
      return url
    }
    return endpoints.releasePageURL
  }

  var safeReleasePageURL: URL? {
    GitHubSignedUpdates.endpoints(for: self)?.releasePageURL
  }
}

private struct UpdateInfoPayload: Decodable {
  let github: GitHubReleaseInfo?
}

struct GitHubSignedEndpoints: Equatable, Sendable {
  let version: String
  let tag: String
  let releasePageURL: URL
  let manifestURL: URL
  let archiveURL: URL
}

enum GitHubSignedUpdateError: Error, Equatable, Sendable {
  case missingManifest
  case network(statusCode: Int?)
  case untrustedURL
  case untrustedRedirect
  case manifestTooLarge
  case archiveTooLarge
  case sizeMismatch
  case invalidManifest
  case invalidSignature

  var isVerificationAnomaly: Bool {
    switch self {
    case .missingManifest, .network:
      return false
    case .untrustedURL, .untrustedRedirect, .manifestTooLarge, .archiveTooLarge,
      .sizeMismatch, .invalidManifest, .invalidSignature:
      return true
    }
  }
}

// URLSession delivers callbacks serially on its private delegate queue. Only
// those callbacks mutate the counters. Chunks are capped before being queued.
final class GitHubDownloadDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
  let chunks: AsyncThrowingStream<Data, Error>.Continuation
  let maxBytes: Int
  let exactSize: Int?
  private var expectedURL: URL
  private var redirects = 0
  private var received = 0
  private var accepted = false

  init(url: URL, maxBytes: Int, exactSize: Int?, chunks: AsyncThrowingStream<Data, Error>.Continuation) {
    self.expectedURL = url
    self.maxBytes = maxBytes
    self.exactSize = exactSize
    self.chunks = chunks
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    guard response.url == expectedURL,
      let target = GitHubSignedUpdates.validateRedirect(
        from: response.url, statusCode: response.statusCode, to: request.url, redirectCount: redirects)
    else {
      chunks.finish(throwing: GitHubSignedUpdateError.untrustedRedirect)
      completionHandler(nil)
      return
    }
    redirects += 1
    expectedURL = target
    // Build a fresh public request rather than forwarding any headers.
    completionHandler(GitHubSignedUpdates.makeRequest(for: target))
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    do {
      guard let http = response as? HTTPURLResponse, response.url == expectedURL, !accepted
      else { throw GitHubSignedUpdateError.untrustedURL }
      if http.statusCode == 404 && exactSize == nil {
        throw GitHubSignedUpdateError.missingManifest
      }
      guard http.statusCode == 200 else {
        throw GitHubSignedUpdateError.network(statusCode: http.statusCode)
      }
      try GitHubSignedUpdates.validateExpectedContentLength(
        http.expectedContentLength, maxBytes: maxBytes, exactSize: exactSize, isArchive: exactSize != nil)
      accepted = true
      completionHandler(.allow)
    } catch {
      chunks.finish(throwing: error)
      completionHandler(.cancel)
    }
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard accepted, data.count <= (exactSize ?? maxBytes) - received else {
      chunks.finish(throwing: GitHubSignedUpdateError.sizeMismatch)
      dataTask.cancel()
      return
    }
    received += data.count
    chunks.yield(data)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    if let error {
      chunks.finish(throwing: error)
    } else if !accepted || received == 0 || exactSize.map({ $0 != received }) == true {
      chunks.finish(throwing: GitHubSignedUpdateError.sizeMismatch)
    } else {
      chunks.finish()
    }
  }
}

enum GitHubSignedUpdates {
  static let officialRepoPrefix = "https://github.com/Jax-Rene/Folo-Free"
  static let manifestAssetName = "Folo-Free-macOS.json"
  static let archiveAssetName = "Folo-Free-macOS.zip"
  static let maxManifestBytes = 16 * 1024
  static let maxArchiveBytes = 16 * 1024 * 1024
  static let maxRedirects = 3
  static let allowedRedirectHosts: Set<String> = [
    "release-assets.githubusercontent.com",
    "objects.githubusercontent.com",
  ]

  static func isValidStrictVersion(_ version: String) -> Bool {
    version.wholeMatch(of: /[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}/) != nil
  }

  static func isValidAssetFileName(_ name: String) -> Bool {
    guard name.wholeMatch(of: /[A-Za-z0-9][A-Za-z0-9._-]{0,127}/) != nil,
      !name.contains("..")
    else { return false }
    return true
  }

  static func releasePageURL(forVersion version: String) -> URL? {
    guard isValidStrictVersion(version) else { return nil }
    return URL(string: "\(officialRepoPrefix)/releases/tag/v\(version)")
  }

  static func manifestURL(forVersion version: String) -> URL? {
    guard isValidStrictVersion(version) else { return nil }
    return URL(string: "\(officialRepoPrefix)/releases/download/v\(version)/\(manifestAssetName)")
  }

  static func archiveURL(forVersion version: String) -> URL? {
    guard isValidStrictVersion(version) else { return nil }
    return URL(string: "\(officialRepoPrefix)/releases/download/v\(version)/\(archiveAssetName)")
  }

  private static func isValidOfficialAsset(_ asset: GitHubReleaseAsset, version: String) -> Bool {
    guard asset.size >= 0, isValidAssetFileName(asset.name) else { return false }
    let expected = "\(officialRepoPrefix)/releases/download/v\(version)/\(asset.name)"
    return asset.url == expected
  }

  // Validate official repo/tag metadata and construct fixed download endpoints
  // without trusting server-supplied download URLs.
  static func endpoints(for release: GitHubReleaseInfo) -> GitHubSignedEndpoints? {
    guard isValidStrictVersion(release.version),
      release.tag == "v\(release.version)",
      release.url == "\(officialRepoPrefix)/releases/tag/v\(release.version)"
    else { return nil }
    if let mac = release.assets.macos, mac.name != archiveAssetName || !isValidOfficialAsset(mac, version: release.version) {
      return nil
    }
    if let android = release.assets.android, !isValidOfficialAsset(android, version: release.version)
    {
      return nil
    }
    guard let page = releasePageURL(forVersion: release.version),
      let manifest = manifestURL(forVersion: release.version),
      let archive = archiveURL(forVersion: release.version),
      isAllowedInitialURL(manifest),
      isAllowedInitialURL(archive)
    else { return nil }
    return GitHubSignedEndpoints(
      version: release.version,
      tag: release.tag,
      releasePageURL: page,
      manifestURL: manifest,
      archiveURL: archive)
  }

  private static func exactHTTPSAuthority(of url: URL) -> String? {
    let raw = url.absoluteString
    guard !raw.contains("\\"),
      raw.unicodeScalars.allSatisfy({ $0.value >= 0x21 && $0.value <= 0x7E }),
      raw.lowercased().hasPrefix("https://")
    else { return nil }
    let afterScheme = raw.dropFirst("https://".count)
    let end =
      afterScheme.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) ?? afterScheme.endIndex
    let authority = String(afterScheme[..<end])
    guard !authority.isEmpty, !authority.contains("@"), !authority.contains(":") else { return nil }
    return authority.lowercased()
  }

  static func isAllowedInitialURL(_ url: URL) -> Bool {
    guard let authority = exactHTTPSAuthority(of: url), authority == "github.com",
      let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
      components.scheme?.lowercased() == "https",
      components.host?.lowercased() == "github.com",
      components.port == nil,
      components.user == nil, components.password == nil,
      components.percentEncodedUser == nil, components.percentEncodedPassword == nil,
      components.query == nil, components.percentEncodedQuery == nil,
      components.fragment == nil, components.percentEncodedFragment == nil
    else { return false }
    let path = components.percentEncodedPath
    let prefix = "/Jax-Rene/Folo-Free/releases/download/v"
    guard path.hasPrefix(prefix) else { return false }
    let tail = path.dropFirst(prefix.count)
    let parts = tail.split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count == 2 else { return false }
    let version = String(parts[0])
    let asset = String(parts[1])
    guard isValidStrictVersion(version),
      asset == manifestAssetName || asset == archiveAssetName
    else { return false }
    return url.absoluteString == "https://github.com\(path)"
  }

  static func isAllowedRedirectURL(_ url: URL) -> Bool {
    guard let authority = exactHTTPSAuthority(of: url),
      allowedRedirectHosts.contains(authority),
      let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
      components.scheme?.lowercased() == "https",
      components.host?.lowercased() == authority,
      components.port == nil,
      components.user == nil, components.password == nil,
      components.percentEncodedUser == nil, components.percentEncodedPassword == nil,
      components.fragment == nil, components.percentEncodedFragment == nil
    else { return false }
    let path = components.percentEncodedPath
    return !path.isEmpty && path.hasPrefix("/")
  }

  static func validateRedirect(
    from currentURL: URL?,
    statusCode: Int,
    to targetURL: URL?,
    redirectCount: Int
  ) -> URL? {
    guard redirectCount >= 0, redirectCount < maxRedirects,
      [301, 302, 303, 307, 308].contains(statusCode),
      let currentURL,
      let targetURL
    else { return nil }
    let sourceAllowed =
      redirectCount == 0 ? isAllowedInitialURL(currentURL) : isAllowedRedirectURL(currentURL)
    guard sourceAllowed, isAllowedRedirectURL(targetURL) else { return nil }
    return targetURL
  }

  static func validateExpectedContentLength(
    _ expectedLength: Int64,
    maxBytes: Int,
    exactSize: Int? = nil,
    isArchive: Bool
  ) throws {
    // Missing Content-Length (-1) is allowed; actual received bytes are still capped.
    guard expectedLength >= 0 else { return }
    if expectedLength == 0 {
      throw isArchive
        ? GitHubSignedUpdateError.sizeMismatch : GitHubSignedUpdateError.invalidManifest
    }
    if expectedLength > Int64(maxBytes) {
      throw isArchive
        ? GitHubSignedUpdateError.archiveTooLarge : GitHubSignedUpdateError.manifestTooLarge
    }
    if let exactSize, expectedLength != Int64(exactSize) {
      throw GitHubSignedUpdateError.sizeMismatch
    }
  }

  static func validateManifest(
    _ data: Data,
    expectedVersion: String,
    for app: UpdateIdentity
  ) throws -> DesktopRelease {
    guard !data.isEmpty else { throw GitHubSignedUpdateError.invalidManifest }
    guard data.count <= maxManifestBytes else { throw GitHubSignedUpdateError.manifestTooLarge }
    guard isValidStrictVersion(expectedVersion) else {
      throw GitHubSignedUpdateError.invalidManifest
    }
    let release: DesktopRelease
    do {
      release = try JSONDecoder().decode(DesktopRelease.self, from: data)
    } catch {
      throw GitHubSignedUpdateError.invalidManifest
    }
    do {
      try release.validate(app)
    } catch {
      throw GitHubSignedUpdateError.invalidSignature
    }
    guard release.version == expectedVersion,
      release.build > app.build,
      compareNumericVersion(release.version, app.version) > 0
    else {
      throw GitHubSignedUpdateError.invalidManifest
    }
    return release
  }

  static func verifyArchive(
    _ archive: Data,
    release: DesktopRelease,
    for app: UpdateIdentity
  ) throws -> MacUpdate {
    guard archive.count <= maxArchiveBytes else { throw GitHubSignedUpdateError.archiveTooLarge }
    guard archive.count == release.size else { throw GitHubSignedUpdateError.sizeMismatch }
    do {
      try release.verify(archive, for: app)
    } catch {
      throw GitHubSignedUpdateError.invalidSignature
    }
    return MacUpdate(release: release, archive: archive)
  }

  fileprivate static func makeRequest(for url: URL) -> URLRequest {
    var request = URLRequest(url: url)
    request.httpMethod = "GET"
    request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
    request.httpShouldHandleCookies = false
    request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
    return request
  }

  private static func makeSession(delegate: GitHubDownloadDelegate) -> URLSession {
    let config = URLSessionConfiguration.ephemeral
    config.urlCredentialStorage = nil
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCache = nil
    config.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
    config.httpAdditionalHeaders = nil
    config.timeoutIntervalForRequest = 30
    config.timeoutIntervalForResource = 45 * 60
    return URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
  }

  static func download(from url: URL, maxBytes: Int, exactSize: Int? = nil) async throws -> Data {
    guard isAllowedInitialURL(url), (1...maxArchiveBytes).contains(maxBytes),
      exactSize.map({ (1...maxBytes).contains($0) }) ?? true
    else { throw GitHubSignedUpdateError.untrustedURL }
    try Task.checkCancellation()
    let (stream, chunks) = AsyncThrowingStream<Data, Error>.makeStream()
    let delegate = GitHubDownloadDelegate(url: url, maxBytes: maxBytes, exactSize: exactSize, chunks: chunks)
    let session = makeSession(delegate: delegate)
    defer { session.invalidateAndCancel() }
    session.dataTask(with: makeRequest(for: url)).resume()
    var data = Data(capacity: exactSize ?? maxBytes)
    for try await chunk in stream {
      try Task.checkCancellation()
      data.append(chunk)
    }
    try Task.checkCancellation()
    return data
  }

  static func fetchUpdate(
    endpoints: GitHubSignedEndpoints,
    for app: UpdateIdentity
  ) async throws -> MacUpdate {
    guard app.channel == "macos-reader", isValidStrictVersion(endpoints.version),
      endpoints.tag == "v\(endpoints.version)",
      endpoints.manifestURL == manifestURL(forVersion: endpoints.version),
      endpoints.archiveURL == archiveURL(forVersion: endpoints.version)
    else { throw GitHubSignedUpdateError.untrustedURL }

    let manifestData = try await download(
      from: endpoints.manifestURL,
      maxBytes: maxManifestBytes)
    let release = try validateManifest(
      manifestData, expectedVersion: endpoints.version, for: app)
    try Task.checkCancellation()

    let archiveData = try await download(
      from: endpoints.archiveURL,
      maxBytes: maxArchiveBytes,
      exactSize: release.size)
    return try verifyArchive(archiveData, release: release, for: app)
  }
}

func compareNumericVersion(_ a: String, _ b: String) -> Int {
  func parts(_ value: String) -> [Int]? {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    let stripped =
      trimmed.hasPrefix("v") || trimmed.hasPrefix("V") ? String(trimmed.dropFirst()) : trimmed
    guard GitHubSignedUpdates.isValidStrictVersion(stripped) else { return nil }
    let segs = stripped.split(separator: ".", omittingEmptySubsequences: false)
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

  enum FeedResult: Sendable {
    case absent, current, available(MacUpdate)
  }

  func check(_ app: UpdateIdentity) async throws -> FeedResult {
    let client = makeSession()
    defer { client.invalidateAndCancel() }
    let root = origin.appending(path: "local/desktop-updates/" + app.channel)
    func get(_ name: String, _ size: Int?) async throws -> Data? {
      let url = root.appending(path: name)
      var request = URLRequest(url: url)
      request.setValue(cookie, forHTTPHeaderField: "Cookie")
      request.setValue(size == nil ? "application/json" : "application/zip", forHTTPHeaderField: "Accept")
      request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
      let (body, res) = try await client.bytes(for: request)
      guard let response = res as? HTTPURLResponse else { throw DesktopIssue.network }
      if response.statusCode == 401 { throw DesktopIssue.signIn }
      // A missing manifest means the server has no private channel. Never
      // treat an invalid signature or a missing signed archive as an opt-out.
      if size == nil && response.url == url && response.statusCode == 404 { return nil }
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
    return try await Self.checkFeed(app, get: get)
  }

  static func checkFeed(
    _ app: UpdateIdentity, get: (String, Int?) async throws -> Data?
  ) async throws -> FeedResult {
    guard let manifest = try await get("latest.json", nil) else { return .absent }
    let release = try JSONDecoder().decode(DesktopRelease.self, from: manifest)
    try release.validate(app)
    guard release.build > app.build else { return .current }
    guard let package = try await get(release.sha256 + ".zip", release.size)
    else { throw DesktopIssue.network }
    try release.verify(package, for: app)
    return .available(MacUpdate(release: release, archive: package))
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
    guard response.statusCode == 200, response.url == url else { throw DesktopIssue.network }
    var data = Data()
    for try await byte in body {
      guard data.count < 32_768 else { return nil }
      data.append(byte)
    }
    let payload = try JSONDecoder().decode(UpdateInfoPayload.self, from: data)
    guard let gh = payload.github else { return nil }
    guard GitHubSignedUpdates.endpoints(for: gh) != nil else { throw DesktopIssue.invalid }
    return gh
  }
}

func updateTitle(_ zh: String, _ en: String, _ ja: String) -> String {
  let language = Locale.preferredLanguages.first ?? "en"
  return language.hasPrefix("zh") ? zh : language.hasPrefix("ja") ? ja : en
}

@MainActor
final class DesktopUpdates: NSObject, ObservableObject {
  static let restartTitle = updateTitle("更新并重启", "Update and Restart", "更新して再起動")
  static let autoTitle = updateTitle("自动更新", "Automatic Updates", "自動アップデート")
  static let manualTitle = updateTitle("检查更新…", "Check for Updates…", "アップデートを確認…")
  let app = UpdateIdentity()
  let currentVersion: String =
    (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "0.0.0"
  var source: @MainActor () async -> DesktopSource? = { nil }
  private let defaults = UserDefaults.standard
  private var task: Task<Void, Never>?
  private var pending: MacUpdate?
  private var installed = false
  private var lastCheck: Date?
  private var resumeAfterCheck = false
  private let autoIntervalSeconds: TimeInterval = 1800
  private let dismissedGitHubTagKey = "DismissedGitHubReleaseTag"
  private let warnedInvalidGitHubTagKey = "WarnedInvalidGitHubReleaseTag"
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
    resumeAfterCheck = false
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
    guard !installed, let app, let update = pending else { return }
    // Consume the verified update once. A failed exchange leaves the old app
    // running, and normal termination must not try to install the same build.
    cancel()
    lastCheck = Date()
    do {
      try update.install(app)
      installed = true
      defaults.removeObject(forKey: "ReaderUpdateIssue")
    } catch {
      message(updateTitle(
        "更新未安装。请确认 Folo Free 位于可写的应用程序文件夹，再重试。",
        "Update not installed. Check that Folo Free is in a writable Applications folder.",
        "インストールできません。書き込み可能なアプリケーションフォルダを確認してください。"))
      return
    }
    do {
      try Self.relaunch(app.bundle)
      NSApp.terminate(nil)
    } catch {
      message(updateTitle(
        "更新已安装。请退出后重新打开 Folo Free。",
        "Update installed. Quit and reopen Folo Free.",
        "更新しました。Folo Free を終了して再度開いてください。"))
    }
  }

  // Pass the path as a literal argument to Launch Services. The explicit -n
  // prevents macOS from handing the open event back to the outgoing process.
  static func relaunch(_ bundle: URL) throws {
    let open = Process()
    open.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    open.arguments = ["-n", bundle.path]
    open.standardInput = FileHandle.nullDevice
    open.standardOutput = FileHandle.nullDevice
    open.standardError = FileHandle.nullDevice
    try open.run()
    open.waitUntilExit()
    guard open.terminationStatus == 0 else { throw DesktopIssue.permission }
  }

  private func message(_ text: String, ready: Bool = false) {
    let alert = NSAlert()
    alert.messageText = "Folo Free"
    alert.informativeText = text
    if ready {
      alert.addButton(withTitle: Self.restartTitle)
      alert.addButton(withTitle: updateTitle("稍后", "Later", "あとで"))
    }
    let answer = alert.runModal()
    if ready && answer == .alertFirstButtonReturn { installSignedUpdateNow() }
  }

  private func stageSignedUpdate(_ update: MacUpdate, manual: Bool) {
    lastCheck = Date()
    pending = update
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
          "已验证 \(name)。更新并重启？", "\(name) is verified. Update and restart?",
          "\(name) に更新して再起動しますか？")
      message(detail, ready: true)
      if !enabled {
        pending = nil
        availableSignedVersion = nil
      }
    }
  }

  private func alertVerificationFailure(tag: String, manual: Bool) {
    if !manual {
      guard defaults.string(forKey: warnedInvalidGitHubTagKey) != tag else { return }
      defaults.set(tag, forKey: warnedInvalidGitHubTagKey)
    }
    let alert = NSAlert()
    alert.alertStyle = .warning
    alert.messageText = updateTitle(
      "Folo Free \(tag) 更新签名验证失败",
      "Update signature verification failed for Folo Free \(tag)",
      "Folo Free \(tag) のアップデート署名検証に失敗しました")
    alert.informativeText = updateTitle(
      "已拒绝安装该更新，且不会提供该版本的直接下载。当前版本可以继续安全使用，请稍后再试或核对官方发布页。",
      "Installation was refused and direct download was withheld. You can keep using your current version safely.",
      "このアップデートのインストールを拒否し、直接ダウンロードを停止しました。現在のバージョンを引き続き安全に利用できます。")
    alert.addButton(withTitle: updateTitle("好", "OK", "OK"))
    _ = alert.runModal()
  }

  private func promptGitHubRelease(_ release: GitHubReleaseInfo, fallbackNotice: String? = nil) {
    let alert = NSAlert()
    alert.messageText = updateTitle(
      "发现新版本 Folo Free \(release.tag)",
      "Folo Free \(release.tag) is available",
      "新しいバージョン Folo Free \(release.tag) があります")
    let fallback = updateTitle(
      "GitHub 已发布新版本 \(release.tag)（当前版本 \(currentVersion)），可前往下载更新。",
      "A new release \(release.tag) is available on GitHub (current: \(currentVersion)).",
      "GitHub で新しいリリース \(release.tag)（現在: \(currentVersion)）が公開されています。")
    let intro = fallbackNotice.map { "\(fallback)\n\($0)" } ?? fallback
    alert.informativeText = release.notes.isEmpty ? intro : "\(intro)\n\n\(release.notes)"
    alert.addButton(withTitle: updateTitle("前往下载", "Download Update", "ダウンロード"))
    alert.addButton(withTitle: updateTitle("稍后", "Later", "あとで"))
    if alert.runModal() == .alertFirstButtonReturn, let url = release.safeDownloadURL {
      NSWorkspace.shared.open(url)
    }
  }

  private func reportCurrent(manual: Bool) {
    lastCheck = Date()
    pending = nil
    availableSignedVersion = nil
    availableGitHubRelease = nil
    if manual {
      message(
        updateTitle("已是最新版本 ", "You have the latest version ", "最新バージョンです ")
          + currentVersion)
    }
  }

  @objc func resume() {
    // Restoring a session may race the initial activation check. Coalesce
    // activations while it is suspended, then reapply the normal throttle.
    if checking {
      resumeAfterCheck = true
    } else {
      check(manual: false)
    }
  }
  @objc func manual() { check(manual: true) }

  func check(manual: Bool) {
    if installed {
      if manual {
        message(updateTitle(
          "更新已安装。请退出后重新打开 Folo Free。",
          "Update installed. Quit and reopen Folo Free.",
          "更新しました。Folo Free を終了して再度開いてください。"))
      }
      return
    }
    if manual && checking {
      message(
        updateTitle(
          "正在检查或下载更新。", "An update check is in progress.", "アップデートを確認中です。"))
      return
    }
    guard !checking, manual || enabled else { return }
    if let pending {
      if manual { stageSignedUpdate(pending, manual: true) }
      return
    }
    if !manual {
      if let lastCheck, (0..<autoIntervalSeconds).contains(Date().timeIntervalSince(lastCheck)) {
        return
      }
    }
    checking = true
    task = Task {
      defer {
        checking = false
        task = nil
        if resumeAfterCheck {
          resumeAfterCheck = false
          check(manual: false)
        }
      }
      do {
        guard let client = await source() else { throw DesktopIssue.signIn }
        try Task.checkCancellation()

        // 1) Prefer the signed self-hosted direct-update channel when configured.
        if let app {
          let result = try await client.check(app)
          guard await source() == client, !Task.isCancelled, manual || enabled else { return }
          switch result {
          case .available(let update):
            stageSignedUpdate(update, manual: manual)
            return
          case .current:
            reportCurrent(manual: manual)
            return
          case .absent:
            break
          }
        }

        // 2) Fall back to GitHub Releases proxied through the self-hosted server.
        try Task.checkCancellation()
        let github = try await client.checkGitHubRelease(force: manual)
        guard await source() == client, !Task.isCancelled, manual || enabled else { return }

        if let github,
          let endpoints = GitHubSignedUpdates.endpoints(for: github),
          compareNumericVersion(endpoints.version, currentVersion) > 0
        {
          // 2a) When the app has a valid embedded signing key, download and verify
          // the official signed GitHub release package into the existing pending flow.
          if let app, app.channel == "macos-reader" {
            do {
              let update = try await GitHubSignedUpdates.fetchUpdate(
                endpoints: endpoints, for: app)
              guard await source() == client, !Task.isCancelled, manual || enabled else { return }
              stageSignedUpdate(update, manual: manual)
              return
            } catch is CancellationError {
              return
            } catch let error as GitHubSignedUpdateError where error.isVerificationAnomaly {
              guard await source() == client, !Task.isCancelled, manual || enabled else { return }
              lastCheck = Date()
              pending = nil
              availableSignedVersion = nil
              availableGitHubRelease = nil
              alertVerificationFailure(tag: endpoints.tag, manual: manual)
              return
            } catch {
              // Missing manifest or transient transport error: never install, and keep
              // an understandable manual fallback path.
              guard await source() == client, !Task.isCancelled, manual || enabled else { return }
              lastCheck = Date()
              pending = nil
              availableSignedVersion = nil
              availableGitHubRelease = github
              let isMissingManifest: Bool
              if case GitHubSignedUpdateError.missingManifest = error {
                isMissingManifest = true
              } else {
                isMissingManifest = false
              }
              let notice =
                isMissingManifest
                ? updateTitle(
                  "该版本暂未提供自动更新签名清单，可前往 GitHub 手动下载更新。",
                  "This release does not include an automatic update manifest. You can download it manually from GitHub.",
                  "このリリースには自動アップデート用マニフェストがありません。GitHub から手動でダウンロードできます。")
                : updateTitle(
                  "无法自动下载官方已签名更新包，可前往 GitHub 手动下载更新。",
                  "Could not automatically download the official signed update package. You can download it manually from GitHub.",
                  "公式の署名済みアップデートを自動ダウンロードできませんでした。GitHub から手動でダウンロードできます。")
              if manual {
                promptGitHubRelease(github, fallbackNotice: notice)
              } else if isMissingManifest,
                defaults.string(forKey: dismissedGitHubTagKey) != github.tag
              {
                defaults.set(github.tag, forKey: dismissedGitHubTagKey)
                promptGitHubRelease(github, fallbackNotice: notice)
              }
              return
            }
          }

          // 2b) No embedded trusted public key: keep manual GitHub release prompt only.
          lastCheck = Date()
          pending = nil
          availableSignedVersion = nil
          availableGitHubRelease = github
          if manual {
            promptGitHubRelease(github)
          } else if defaults.string(forKey: dismissedGitHubTagKey) != github.tag {
            defaults.set(github.tag, forKey: dismissedGitHubTagKey)
            promptGitHubRelease(github)
          }
          return
        }

        guard github != nil else { throw DesktopIssue.network }
        reportCurrent(manual: manual)
      } catch {
        guard !Task.isCancelled else { return }
        // No authenticated check took place. A newly restored session must
        // be able to retry immediately, including after a 401.
        if case DesktopIssue.signIn = error {
          lastCheck = nil
          if manual {
            message(
              updateTitle(
                "请先登录阅读器。", "Sign in to the reader first.", "先にログインしてください。"))
          }
          return
        }
        lastCheck = Date()
        guard manual else { return }
        message(
          updateTitle(
            "无法获取或验证更新，当前版本可以继续使用。",
            "Could not verify the update. You can keep using this version.",
            "アップデートを確認できません。現在のバージョンを引き続き利用できます。"))
      }
    }
  }

  @objc private func quit() {
    task?.cancel()
    guard enabled, !installed, let app, let pending else { return }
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
