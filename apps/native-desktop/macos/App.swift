import SwiftUI

@main
struct FoloDesktop: App {
  @StateObject private var updates = DesktopUpdates()

  var body: some Scene {
    Window("Folo Free QA", id: "reader") {
      LibraryView(updates: updates).frame(minWidth: 800, minHeight: 520).tint(.orange)
    }
    .commands {
      CommandGroup(after: .appInfo) {
        if updates.app != nil {
          Button(DesktopUpdates.manualTitle) { updates.manual() }
          Toggle(
            DesktopUpdates.autoTitle,
            isOn: Binding(
              get: { updates.enabled }, set: { updates.setEnabled($0) }))
        }
      }
    }
  }
}

struct LibraryView: View {
  @ObservedObject var updates: DesktopUpdates
  @State private var client = Reader(transport: Transport(), service: "dev.jaxrene.folo.desktop.qa")
  @State private var address = ""
  @State private var password = ""
  @State private var signedIn = false
  @State private var busy = false
  @State private var message = ""
  @State private var rows: [Row] = []
  @State private var title = ""
  @State private var article = ""

  private func reset() {
    updates.cancel()
    rows = []
    title = ""
    article = ""
    signedIn = false
  }
  private func run(_ work: @escaping @MainActor () async throws -> Void) {
    guard !busy else { return }
    busy = true
    message = ""
    Task {
      defer { busy = false }
      do { try await work() } catch Failure.address { message = "请输入 HTTPS 服务根地址" } catch Failure
        .unauthorized
      {
        reset()
        message = "密码错误或会话已过期"
      } catch Failure.storage { message = "无法读写钥匙串，请检查权限" } catch { message = "请求失败，请检查服务地址和网络后重试" }
    }
  }
  var body: some View {
    VStack {
      if busy { ProgressView().controlSize(.small) }
      if !message.isEmpty { Text(message).foregroundStyle(.red).padding(8) }
      if signedIn {
        NavigationSplitView {
          List {
            ForEach(rows) { row in
              Button {
                run {
                  article = try await client.open(row.id)
                  title = row.entries.title
                  if let index = rows.firstIndex(where: { $0.id == row.id }) {
                    rows[index].read = true
                  }
                }
              } label: {
                VStack(alignment: .leading, spacing: 5) {
                  Text(row.feeds.title).font(.caption).foregroundStyle(.secondary)
                  Text(row.entries.title).fontWeight(row.read ? .regular : .bold)
                    .foregroundStyle(row.read ? Color.secondary : .primary).lineLimit(3)
                }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 6)
                  .contentShape(Rectangle())
              }.buttonStyle(.plain)
            }
          }.navigationSplitViewColumnWidth(300)
            .toolbar {
              Button("刷新") { run { rows = try await client.list() } }
              Button("退出") {
                run {
                  defer { reset() }
                  try await client.logout()
                }
              }
            }
        } detail: {
          if title.isEmpty {
            ContentUnavailableView(rows.isEmpty ? "暂无文章" : "选择文章", systemImage: "newspaper")
          } else {
            ScrollView {
              VStack(alignment: .leading, spacing: 22) {
                Text(title).font(.largeTitle.bold())
                Text(article).font(.system(size: 17)).lineSpacing(7)
              }.textSelection(.enabled).frame(maxWidth: 680, alignment: .leading).padding(32)
            }.id(title)
          }
        }
      } else {
        VStack(spacing: 16) {
          Text("Folo Free").font(.largeTitle.bold())
          TextField("HTTPS 服务地址", text: $address)
          SecureField("阅读密码", text: $password)
          Button("登录") {
            run {
              let secret = password
              password = ""
              try await client.login(address, secret)
              signedIn = true
              rows = try await client.list()
              updates.resume()
            }
          }.buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
            .disabled(address.isEmpty || password.isEmpty)
        }.textFieldStyle(.roundedBorder).controlSize(.large).frame(width: 320)
      }
    }.disabled(busy).onAppear {
      updates.source = { [weak client] in client?.updateSource }
      if updates.app != nil { updates.showInstallIssueIfNeeded() }
      run {
        if try await client.restore() {
          address = client.origin
          signedIn = true
          rows = try await client.list()
          updates.resume()
        }
      }
    }
  }
}
