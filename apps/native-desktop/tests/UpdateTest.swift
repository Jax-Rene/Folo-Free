import Foundation

@main
enum UpdateTest {
  static func rejected(_ test: () throws -> Void) {
    do {
      try test()
      fatalError("Invalid update was accepted")
    } catch {}
  }

  static func main() throws {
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
