import AppKit
import WebKit

@MainActor
func chooseSite() -> Site? {
  if let address = Bundle.main.object(forInfoDictionaryKey: "ReaderOrigin") as? String {
    return Site(address)
  }
  if let profile = DesktopProfile.load(UpdateIdentity()) {
    return Site(profile.origin)
  }
  let defaults = UserDefaults.standard
  let saved = defaults.string(forKey: "ServerURL") ?? ""
  if !NSEvent.modifierFlags.contains(.option), let site = Site(saved) { return site }

  let prompt = NSAlert()
  prompt.messageText = label("连接到自托管阅读器", "Connect to your reader", "リーダーに接続")
  prompt.informativeText = label(
    "请输入你信任的 HTTPS 站点地址。按住 Option 启动可更换地址。",
    "Enter your trusted HTTPS origin. Hold Option at launch to change it.",
    "信頼できる HTTPS の URL を入力。起動時に Option を押すと変更できます。")
  let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 330, height: 24))
  field.placeholderString = "https://reader.example.com"
  field.stringValue = saved
  prompt.accessoryView = field
  prompt.window.initialFirstResponder = field
  prompt.addButton(withTitle: label("连接", "Connect", "接続"))
  prompt.addButton(withTitle: label("取消", "Cancel", "キャンセル"))
  NSApp.activate(ignoringOtherApps: true)
  while prompt.runModal() == .alertFirstButtonReturn {
    let address = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    if let site = Site(address) {
      defaults.set(address, forKey: "ServerURL")
      return site
    }
    prompt.informativeText = label(
      "请输入有效的 HTTPS 根地址。", "Enter a valid HTTPS origin.", "有効な HTTPS URL を入力してください。")
  }
  return nil
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
guard let site = chooseSite() else { exit(0) }
let reader = Reader(site: site, store: .default())
app.delegate = reader
app.run()
