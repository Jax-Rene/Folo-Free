import AppKit
import WebKit

let app = NSApplication.shared
guard let address = Bundle.main.object(forInfoDictionaryKey: "ReaderOrigin") as? String,
  let site = Site(address)
else { exit(1) }
let reader = Reader(site: site, store: .default())
app.setActivationPolicy(.regular)
app.delegate = reader
app.run()
