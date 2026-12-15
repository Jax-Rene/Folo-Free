import AppKit
import CryptoKit
import Foundation

enum DesktopIssue: Error {
  case invalid, signIn, network, permission
}

struct UpdateIdentity: Sendable {
  let channel: String
  let bundleID: String
  let build: Int
  let publicKey: String
  let version: String
  let bundle: URL

  init?(_ app: Bundle = .main) {
    guard let id = app.bundleIdentifier,
      let key = app.object(forInfoDictionaryKey: "FoloUpdatePublicKey") as? String,
      let number = app.object(forInfoDictionaryKey: "CFBundleVersion") as? String,
      let build = Int(number), build > 0,
      let version = app.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
      let data = Data(base64Encoded: key),
      (try? P256.Signing.PublicKey(derRepresentation: data)) != nil
    else { return nil }
    switch id {
    case "io.github.folo-free.reader": channel = "macos-reader"
    case "dev.jaxrene.folo.desktop.qa": channel = "macos-qa"
    default: return nil
    }
    self.bundleID = id
    self.build = build
    self.version = version
    self.publicKey = key
    self.bundle = app.bundleURL
  }

  func check(_ encoded: String, _ fields: String...) throws {
    guard let der = Data(base64Encoded: publicKey), let bytes = Data(base64Encoded: encoded),
      let key = try? P256.Signing.PublicKey(derRepresentation: der),
      let signature = try? P256.Signing.ECDSASignature(derRepresentation: bytes),
      key.isValidSignature(signature, for: Data((fields.joined(separator: "\n") + "\n").utf8))
    else { throw DesktopIssue.invalid }
  }

  var support: URL {
    URL.applicationSupportDirectory.appending(path: bundleID, directoryHint: .isDirectory)
  }
}

func desktopDigest(_ data: Data) -> String {
  SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

// Deployment details live outside the app. Only a locally approved script can sign in.
struct DesktopProfile: Decodable {
  let channel, origin, helper, signature: String

  static func load(_ identity: UpdateIdentity?) -> DesktopProfile? {
    guard let identity,
      let bytes = try? Data(contentsOf: identity.support.appending(path: "Reader.json")),
      let profile = try? JSONDecoder().decode(Self.self, from: bytes),
      profile.channel == identity.channel,
      (try? identity.check(
        profile.signature, "FoloFree/site/1", profile.channel,
        profile.origin, profile.helper)) != nil
    else { return nil }
    return profile
  }

  func loginTool(_ identity: UpdateIdentity, site: URL) -> URL? {
    let tool = identity.support.appending(path: "Login.sh")
    guard channel == "macos-reader", origin == site.absoluteString,
      let attrs = try? FileManager.default.attributesOfItem(atPath: tool.path),
      attrs[.type] as? FileAttributeType == .typeRegular,
      (attrs[.ownerAccountID] as? NSNumber)?.uint32Value == getuid(),
      (attrs[.posixPermissions] as? NSNumber)?.intValue == 0o600,
      let bytes = try? Data(contentsOf: tool), desktopDigest(bytes) == helper
    else { return nil }
    return tool
  }
}

struct DesktopRelease: Decodable, Sendable {
  let channel, version: String
  let build, size: Int
  let sha256, signature: String

  func validate(_ app: UpdateIdentity) throws {
    guard app.channel == channel, build > 0, build < 1_000_000_000,
      (1...16 * 1024 * 1024).contains(size),
      version.wholeMatch(of: /[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}/) != nil,
      sha256.wholeMatch(of: /[a-f0-9]{64}/) != nil
    else { throw DesktopIssue.invalid }
    try app.check(
      signature, "FoloFree/update/1", channel, version, String(build), String(size), sha256)
    if build > app.build && version.compare(app.version, options: .numeric) == .orderedAscending {
      throw DesktopIssue.invalid
    }
  }

  func verify(_ bytes: Data, for app: UpdateIdentity) throws {
    try validate(app)
    guard build > app.build, bytes.count == size, desktopDigest(bytes) == sha256
    else { throw DesktopIssue.invalid }
  }
}

struct MacUpdate: Sendable {
  let release: DesktopRelease
  let archive: Data

  private func run(_ path: String, _ arguments: [String]) throws {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: path)
    process.arguments = arguments
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
    process.waitUntilExit()
    guard process.terminationStatus == 0 else { throw DesktopIssue.invalid }
  }

  private func checkBundle(_ url: URL, _ app: UpdateIdentity, build: Int, version: String) throws {
    let file = url.appending(path: "Contents/Info.plist")
    let plist =
      try PropertyListSerialization.propertyList(
        from: Data(contentsOf: file), format: nil) as? [String: Any]
    guard let plist,
      plist["CFBundleIdentifier"] as? String == app.bundleID,
      plist["CFBundleVersion"] as? String == String(build),
      plist["CFBundleShortVersionString"] as? String == version,
      plist["FoloUpdatePublicKey"] as? String == app.publicKey,
      plist["CFBundleExecutable"] as? String
        == (app.channel == "macos-reader" ? "FoloFree" : "FoloQA"),
      plist["ReaderOrigin"] == nil,
      !FileManager.default.fileExists(
        atPath: url.appending(path: "Contents/Resources/Login.sh").path)
    else { throw DesktopIssue.invalid }
    try run(
      "/usr/bin/codesign", ["--verify", "--strict", "--deep", "--all-architectures", url.path])
  }

  // Called on normal termination. A same-volume exchange leaves the current app in
  // place if macOS denies the operation. No helper runs with elevated privileges.
  func install(_ app: UpdateIdentity) throws {
    try release.verify(archive, for: app)
    let fm = FileManager.default
    let current = app.bundle
    let parent = current.deletingLastPathComponent()
    guard current.pathExtension == "app", fm.isWritableFile(atPath: parent.path),
      try current.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == false
    else { throw DesktopIssue.permission }
    try checkBundle(current, app, build: app.build, version: app.version)
    let stage = parent.appending(
      path: ".FoloUpdate-" + UUID().uuidString, directoryHint: .isDirectory)
    try fm.createDirectory(
      at: stage, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? fm.removeItem(at: stage) }
    let zip = stage.appending(path: "update.zip")
    try archive.write(to: zip, options: .withoutOverwriting)
    try run("/usr/bin/ditto", ["-x", "-k", zip.path, stage.path])
    let name = app.channel == "macos-reader" ? "Folo Free.app" : "Folo Free QA.app"
    let next = stage.appending(path: name, directoryHint: .isDirectory)
    guard try next.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == false
    else { throw DesktopIssue.invalid }
    try checkBundle(next, app, build: release.build, version: release.version)
    guard renamex_np(current.path, next.path, UInt32(RENAME_SWAP)) == 0 else {
      throw DesktopIssue.permission
    }
  }
}
