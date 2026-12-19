import SwiftUI
import UniformTypeIdentifiers

struct SidebarView: View {
  @ObservedObject var store: AppStore
  @State private var expandedCategories: Set<String> = []
  @State private var deletingFeed: FeedSummary?

  var body: some View {
    List(selection: $store.selection) {
      Section {
        Label("全部文章", systemImage: "tray.full")
          .badge(store.totalUnread > 0 ? store.totalUnread : 0)
          .tag(SidebarSelection.all)
        Label("未读", systemImage: "circle.inset.filled")
          .badge(store.totalUnread > 0 ? store.totalUnread : 0)
          .tag(SidebarSelection.unread)
        Label("收藏", systemImage: "star.fill")
          .tag(SidebarSelection.starred)
      }

      if !store.categoryGroups.isEmpty {
        Section("分类") {
          ForEach(store.categoryGroups) { group in
            DisclosureGroup(
              isExpanded: Binding(
                get: { expandedCategories.contains(group.name) },
                set: { expanded in
                  if expanded {
                    expandedCategories.insert(group.name)
                  } else {
                    expandedCategories.remove(group.name)
                  }
                })
            ) {
              ForEach(group.feeds) { feed in
                feedRow(feed)
              }
            } label: {
              let count = store.unreadCount(for: group)
              Label(group.name, systemImage: "folder")
                .badge(count > 0 ? count : 0)
                .tag(SidebarSelection.category(group.name))
            }
          }
        }
      }

      if !store.uncategorizedFeeds.isEmpty {
        Section("订阅源") {
          ForEach(store.uncategorizedFeeds) { feed in
            feedRow(feed)
          }
        }
      }
    }
    .listStyle(.sidebar)
    .navigationSplitViewColumnWidth(min: 200, ideal: 245, max: 340)
    .onChange(of: store.categoryGroups.map(\.name)) { _, names in
      if expandedCategories.isEmpty {
        expandedCategories = Set(names)
      }
    }
    .onAppear {
      if expandedCategories.isEmpty {
        expandedCategories = Set(store.categoryGroups.map(\.name))
      }
    }
    .toolbar {
      ToolbarItemGroup {
        Button {
          store.showingAddSubscription = true
        } label: {
          Label("添加订阅", systemImage: "plus")
        }
        .help("添加 RSS/Atom 订阅 (⌘N)")

        Menu {
          Button {
            pickOPMLImport()
          } label: {
            Label("导入 OPML…", systemImage: "square.and.arrow.down")
          }
          Button {
            pickOPMLExport()
          } label: {
            Label("导出 OPML…", systemImage: "square.and.arrow.up")
          }
          Divider()
          Button {
            Task { await store.refreshRemoteFeeds() }
          } label: {
            Label("刷新全部订阅", systemImage: "arrow.clockwise")
          }
          Divider()
          Button(role: .destructive) {
            Task { await store.logout() }
          } label: {
            Label("退出登录", systemImage: "rectangle.portrait.and.arrow.right")
          }
        } label: {
          Label("更多", systemImage: "ellipsis.circle")
        }
        .help("订阅管理与 OPML")
      }
    }
    .confirmationDialog(
      "确认取消订阅「\(deletingFeed?.title ?? "")」？",
      isPresented: Binding(
        get: { deletingFeed != nil },
        set: { if !$0 { deletingFeed = nil } }),
      titleVisibility: .visible
    ) {
      Button("取消订阅", role: .destructive) {
        if let target = deletingFeed {
          deletingFeed = nil
          Task { await store.deleteSubscription(feedId: target.feedId) }
        }
      }
      Button("保留", role: .cancel) { deletingFeed = nil }
    } message: {
      Text("取消订阅将同时删除该源的所有文章、收藏和 AI 缓存。")
    }
  }

  private func feedRow(_ feed: FeedSummary) -> some View {
    let unread = store.unreadCount(for: feed.feedId)
    return HStack(spacing: 8) {
      FeedMonogramIcon(feedId: feed.id, title: feed.title, size: 17)
      Text(feed.title)
        .lineLimit(1)
      Spacer(minLength: 4)
      if let error = feed.error, !error.isEmpty {
        Image(systemName: "exclamationmark.triangle.fill")
          .font(.caption2)
          .foregroundStyle(.orange)
          .help("抓取失败：\(error)")
      }
    }
    .badge(unread > 0 ? unread : 0)
    .tag(SidebarSelection.feed(feed.feedId))
    .contextMenu {
      Button("刷新此源") {
        Task { await store.refreshRemoteFeeds(feedId: feed.feedId) }
      }
      Button("全部标为已读") {
        Task { await store.markAllRead(targetFeedId: feed.feedId) }
      }
      Divider()
      Button("编辑订阅…") {
        store.editingFeed = feed
      }
      Button("取消订阅…", role: .destructive) {
        deletingFeed = feed
      }
    }
  }

  private func pickOPMLImport() {
    let panel = NSOpenPanel()
    panel.allowedContentTypes = [.xml, UTType(filenameExtension: "opml") ?? .xml]
    panel.allowsMultipleSelection = false
    panel.canChooseDirectories = false
    panel.title = "导入 OPML 订阅"
    if panel.runModal() == .OK, let url = panel.url {
      Task { await store.importOPML(from: url) }
    }
  }

  private func pickOPMLExport() {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = "folo-free.opml"
    panel.allowedContentTypes = [UTType(filenameExtension: "opml") ?? .xml]
    panel.title = "导出 OPML 订阅"
    if panel.runModal() == .OK, let url = panel.url {
      Task { await store.exportOPML(to: url) }
    }
  }
}
