import AppKit
import WebKit

let trusted = Site("https://reader.example.com")!
precondition(Site("http://reader.example.com") == nil)
precondition(Site("https://reader.example.com/blog") == nil)
precondition(trusted.contains(URL(string: "https://reader.example.com:443/manage")!))
for bad in [
  "http://reader.example.com", "https://reader.example.com.evil.test",
  "https://reader.example.com:8443", "file:///tmp/foo", "https://user@reader.example.com",
] {
  precondition(!trusted.contains(URL(string: bad)!))
}
if CommandLine.arguments.dropFirst().first == "--check-sites" {
  print("PASS HTTPS origin checks")
  exit(0)
}
let app = NSApplication.shared
let site = Site(loopback: URL(string: CommandLine.arguments[1])!)
let reader = Reader(site: site, store: .nonPersistent())
app.setActivationPolicy(.accessory)
app.delegate = reader
@MainActor func waitFor(_ condition: String, _ stage: String) async {
  for _ in 0..<120 {
    if (try? await reader.web.evaluateJavaScript(condition)) as? Bool == true {
      print("PASS", stage)
      return
    }
    try? await Task.sleep(for: .milliseconds(150))
  }
  print("FAIL", stage, reader.web.url?.path ?? "-", reader.window.attachedSheet != nil)
  exit(1)
}
@MainActor func testReader() async throws {
  await waitFor("!!document.querySelector('#password')", "login")
  let data = FileHandle.standardInput.availableData
  let input = String(decoding: data, as: UTF8.self)
  reader.web.callAsyncJavaScript(
    "document.getElementById('password').value=value; document.querySelector('#login').requestSubmit(); return true;",
    arguments: ["value": input], in: nil, in: .page)
  await waitFor("!!document.querySelector('[data-testid=local-manage]')", "desktop reader")
  reader.manage()
  await waitFor("!!document.querySelector('#feeds .row strong')", "subscriptions")
  _ = try await reader.web.evaluateJavaScript("document.querySelector('a[download]').click()")
  try await Task.sleep(for: .milliseconds(650))
  guard let sheet = reader.window.attachedSheet as? NSSavePanel else {
    print("FAIL save panel")
    exit(1)
  }
  sheet.cancel(nil)
  print("PASS export panel")
  try await Task.sleep(for: .milliseconds(400))
  reader.home()
  await waitFor("!!document.querySelector('[data-entry-id] a')", "timeline")
  _ = try await reader.web.evaluateJavaScript("document.querySelector('[data-entry-id] a').click()")
  await waitFor("!!document.querySelector('[data-testid=local-summary]')", "article")
  _ = try await reader.web.evaluateJavaScript(
    "document.querySelector('[data-testid=local-summary]').click()")
  await waitFor("document.body.innerText.includes('Test summary')", "AI mock")
  reader.reload()
  try await Task.sleep(for: .milliseconds(500))
  await waitFor("!!document.querySelector('[data-testid=local-manage]')", "reload")
  reader.manage()
  await waitFor("!!document.querySelector('#feeds .row strong')", "manage after reload")
  _ = try await reader.web.evaluateJavaScript("document.querySelector('#logout').click()")
  await waitFor("!!document.querySelector('#password')", "logout")
  exit(0)
}
Task { @MainActor in
  do {
    try await testReader()
  } catch {
    print("FAIL reader interaction")
    exit(1)
  }
}
app.run()
