import Foundation

@main
enum UpdateTest {
  static func rejected(_ test: () throws -> Void) {
    do {
      try test()
      fatalError("Invalid update was accepted")
    } catch {}
  }

  static func publicFeed(
    app: UpdateIdentity, release: DesktopRelease, manifest: Data, archive: Data
  ) throws {
    typealias Feed = GitHubSignedUpdates
    let tag = "v\(release.version)"
    let root = Feed.officialRepoPrefix + "/releases"
    let mac = GitHubReleaseAsset(
      name: Feed.archiveAssetName, size: archive.count,
      url: "\(root)/download/\(tag)/\(Feed.archiveAssetName)")
    func info(_ version: String, _ page: String, _ asset: GitHubReleaseAsset) -> GitHubReleaseInfo {
      GitHubReleaseInfo(
        tag: tag, version: version, name: tag, url: page, publishedAt: nil, notes: "",
        assets: GitHubReleaseAssets(android: nil, macos: asset))
    }
    let page = "\(root)/tag/\(tag)"
    let endpoints = Feed.endpoints(for: info(release.version, page, mac))!
    precondition(endpoints.archiveURL.absoluteString == mac.url)
    precondition(Feed.endpoints(for: info("1.2.3/..", page, mac)) == nil)
    precondition(Feed.endpoints(for: info(release.version, page + "/other", mac)) == nil)
    let wrong = GitHubReleaseAsset(name: mac.name, size: mac.size, url: mac.url + "?next=bad")
    precondition(Feed.endpoints(for: info(release.version, page, wrong)) == nil)
    let asset = URL(string: "https://release-assets.githubusercontent.com/path?sig=test")!
    func redirect(_ to: URL, _ count: Int = 0) -> URL? {
      Feed.validateRedirect(
        from: count == 0 ? endpoints.manifestURL : asset, statusCode: 302, to: to,
        redirectCount: count)
    }
    precondition(redirect(asset) == asset && redirect(asset, 3) == nil)
    for url in [
      "http://release-assets.githubusercontent.com/path",
      "https://user@objects.githubusercontent.com/path",
      "https://objects.githubusercontent.com:443/path",
      "https://objects.githubusercontent.com.example.org/path",
      "https://github.com/Jax-Rene/Folo-Free/login",
    ] {
      precondition(redirect(URL(string: url)!) == nil)
    }
    try Feed.validateExpectedContentLength(-1, maxBytes: 4096, isArchive: false)
    rejected { try Feed.validateExpectedContentLength(4097, maxBytes: 4096, isArchive: false) }
    rejected {
      try Feed.validateExpectedContentLength(17, maxBytes: 64, exactSize: 18, isArchive: true)
    }
    rejected { _ = try Feed.validateManifest(manifest, expectedVersion: "99.99.99", for: app) }
    rejected {
      _ = try Feed.validateManifest(Data(count: Feed.maxManifestBytes + 1),
                                    expectedVersion: release.version, for: app)
    }
    let signed = try Feed.validateManifest(manifest, expectedVersion: release.version, for: app)
    rejected { _ = try Feed.verifyArchive(Data(archive.dropLast()), release: signed, for: app) }
    _ = try Feed.verifyArchive(archive, release: signed, for: app)
    print("PASS GitHub release, bounded downloads, restricted redirects and signed metadata")
  }

  // Drive URLSession callbacks without network access. No request is resumed.
  static func transportTests() async throws {
    let session = URLSession(configuration: .ephemeral)
    defer { session.invalidateAndCancel() }
    let url = GitHubSignedUpdates.manifestURL(forVersion: "1.2.3")!
    let asset = URL(string: "https://release-assets.githubusercontent.com/package?token=example")!
    func response(_ url: URL, _ status: Int) -> HTTPURLResponse {
      HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!
    }
    func run(
      status: Int = 200, exact: Int? = nil, pieces: [Data],
      expecting failure: GitHubSignedUpdateError?
    ) async throws {
      let (stream, chunks) = AsyncThrowingStream<Data, Error>.makeStream()
      let delegate = GitHubDownloadDelegate(url: url, maxBytes: 4, exactSize: exact, chunks: chunks)
      let task = session.dataTask(with: url)
      defer { task.cancel() }
      var request = URLRequest(url: asset)
      request.setValue("private=test", forHTTPHeaderField: "Cookie")
      request.setValue("test", forHTTPHeaderField: "Authorization")
      delegate.urlSession(
        session, task: task, willPerformHTTPRedirection: response(url, 302), newRequest: request
      ) { next in
        precondition(next?.url == asset && next?.httpShouldHandleCookies == false)
        precondition(next?.value(forHTTPHeaderField: "Cookie") == nil)
        precondition(next?.value(forHTTPHeaderField: "Authorization") == nil)
      }
      delegate.urlSession(session, dataTask: task, didReceive: response(asset, status)) { action in
        precondition(action == (status == 200 ? .allow : .cancel))
      }
      for part in pieces { delegate.urlSession(session, dataTask: task, didReceive: part) }
      delegate.urlSession(session, task: task, didCompleteWithError: nil)
      var received = Data()
      do {
        for try await part in stream { received.append(part) }
        precondition(failure == nil && received == pieces.reduce(Data(), +))
      } catch let error as GitHubSignedUpdateError {
        precondition(error == failure && received.count <= (exact ?? 4))
      }
    }
    try await run(status: 404, pieces: [], expecting: .missingManifest)
    try await run(status: 404, exact: 3, pieces: [], expecting: .network(statusCode: 404))
    try await run(pieces: [Data([1, 2, 3]), Data([4, 5])], expecting: .sizeMismatch)
    try await run(exact: 3, pieces: [Data([1, 2])], expecting: .sizeMismatch)
    try await run(exact: 3, pieces: [Data([1, 2]), Data([3, 4])], expecting: .sizeMismatch)
    try await run(exact: 3, pieces: [Data([1, 2]), Data([3])], expecting: nil)
    print("PASS redirect strips credentials, missing assets, truncated and oversized streams")
  }

  static func privateFeed(
    app: UpdateIdentity, release: DesktopRelease, previous: Data, manifest: Data, archive: Data
  ) async throws {
    guard case .absent = try await DesktopSource.checkFeed(app, get: { _, _ in nil }),
      case .current = try await DesktopSource.checkFeed(app, get: { name, size in
        precondition(name == "latest.json" && size == nil)
        return previous
      })
    else { fatalError("A valid private pin must not fall back to GitHub") }
    guard case .available = try await DesktopSource.checkFeed(app, get: { name, size in
      if name == "latest.json" { return manifest }
      precondition(name == release.sha256 + ".zip" && size == archive.count)
      return archive
    }) else { fatalError("Private update was ignored") }
    do {
      _ = try await DesktopSource.checkFeed(app, get: { _, size in size == nil ? manifest : nil })
      fatalError("A missing private package must not fall back to GitHub")
    } catch DesktopIssue.network {}
    print("PASS private channel precedence and missing feed handling")
  }

  @MainActor
  static func checkActivation() async throws {
    let updater = DesktopUpdates()
    var attempts = 0
    updater.source = {
      attempts += 1
      return nil
    }
    updater.resume()
    while updater.checking { try await Task.sleep(for: .milliseconds(5)) }
    precondition(attempts == 1)
    // A sign-in callback arriving after the first check must not wait 30 min.
    updater.resume()
    precondition(updater.checking)
    // Additional callbacks during the same check collapse into one retry.
    updater.resume()
    updater.resume()
    while updater.checking { try await Task.sleep(for: .milliseconds(5)) }
    precondition(attempts == 3)
    updater.cancel()
    print("PASS startup before authentication and coalesced session restoration")
  }

  static func main() async throws {
    let args = CommandLine.arguments
    let prior = URL(fileURLWithPath: args[1])
    let releaseRoot = URL(fileURLWithPath: args[2])
    let app = UpdateIdentity(Bundle(url: prior)!)!
    let channel = app.channel
    let folder = releaseRoot.appending(path: channel)
    let manifest = try Data(contentsOf: folder.appending(path: "latest.json"))
    let release = try JSONDecoder().decode(DesktopRelease.self, from: manifest)
    var archive = try Data(contentsOf: folder.appending(path: release.sha256 + ".zip"))
    try release.verify(archive, for: app)
    try publicFeed(app: app, release: release, manifest: manifest, archive: archive)
    let previous = try Data(contentsOf: releaseRoot.deletingLastPathComponent()
      .appending(path: "current/macos-reader/latest.json"))
    try await transportTests()
    try await checkActivation()
    rejected {
      _ = try GitHubSignedUpdates.validateManifest(previous, expectedVersion: app.version, for: app)
    }
    try await privateFeed(app: app, release: release, previous: previous, manifest: manifest, archive: archive)
    let other = channel == "macos-reader" ? "macos-qa" : "macos-reader"
    let foreign = try Data(contentsOf: releaseRoot.appending(path: other + "/latest.json"))
    rejected { try JSONDecoder().decode(DesktopRelease.self, from: foreign).validate(app) }
    var edited = try JSONSerialization.jsonObject(with: manifest) as! [String: Any]
    edited["build"] = release.build + 1
    rejected {
      try JSONDecoder().decode(
        DesktopRelease.self, from: JSONSerialization.data(withJSONObject: edited)
      )
      .validate(app)
    }
    let original = try Data(contentsOf: prior.appending(path: "Contents/Info.plist"))
    archive[0] ^= 1
    rejected { try MacUpdate(release: release, archive: archive).install(app) }
    let intact = try Data(contentsOf: prior.appending(path: "Contents/Info.plist"))
    precondition(intact == original)
    archive[0] ^= 1
    let verified = MacUpdate(release: release, archive: archive)
    try verified.install(app)
    let new = try Data(contentsOf: prior.appending(path: "Contents/Info.plist"))
    let info = try PropertyListSerialization.propertyList(from: new, format: nil) as! [String: Any]
    precondition(info["CFBundleVersion"] as? String == String(release.build))
    precondition(info["CFBundleShortVersionString"] as? String == release.version)
    precondition(info["CFBundleIdentifier"] as? String == app.bundleID)
    rejected { try verified.install(app) }
    print(
      "PASS", channel,
      "verified archive, tamper and cross-channel refusal, atomic replacement and replay rejection")
  }
}
