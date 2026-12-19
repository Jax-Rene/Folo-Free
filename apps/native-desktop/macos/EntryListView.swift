import AppKit
import SwiftUI

struct EntryListView: View {
  @ObservedObject var store: AppStore
  @ObservedObject var settings: ReaderSettings

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Image(systemName: "magnifyingglass")
          .foregroundStyle(.secondary)
          .font(.caption)
        TextField("筛选当前列表…", text: $store.searchText)
          .textFieldStyle(.plain)
          .font(.subheadline)
        if !store.searchText.isEmpty {
          Button {
            store.searchText = ""
          } label: {
            Image(systemName: "xmark.circle.fill")
              .foregroundStyle(.tertiary)
          }
          .buttonStyle(.plain)
        }
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 6)
      .background(Color.primary.opacity(0.05))
      .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
      .padding(.horizontal, 10)
      .padding(.vertical, 8)

      Divider()

      if store.isLoadingEntries && store.entries.isEmpty {
        Spacer()
        ProgressView("加载文章…")
          .controlSize(.small)
        Spacer()
      } else if store.displayedEntries.isEmpty {
        Spacer()
        ContentUnavailableView(
          store.searchText.isEmpty ? "暂无文章" : "没有匹配的文章",
          systemImage: store.searchText.isEmpty ? "tray" : "magnifyingglass")
        Spacer()
      } else {
        List(selection: $store.selectedEntryId) {
          ForEach(store.displayedEntries) { row in
            EntryRowCard(row: row, isSelected: store.selectedEntryId == row.id)
              .tag(row.id)
              .listRowSeparator(.visible)
              .contextMenu {
                Button(row.read ? "标为未读" : "标为已读") {
                  store.toggleRead(row.id)
                }
                Button(row.isStarred ? "取消收藏" : "收藏") {
                  store.toggleStarred(row.id)
                }
                if let raw = row.entries.url, let url = URL(string: raw),
                  ["https", "http"].contains(url.scheme?.lowercased() ?? "")
                {
                  Divider()
                  Button("在浏览器中打开") {
                    NSWorkspace.shared.open(url)
                  }
                  Button("复制链接") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(raw, forType: .string)
                    store.showBanner("已复制文章链接")
                  }
                }
              }
              .onAppear {
                if row.id == store.displayedEntries.last?.id && store.searchText.isEmpty {
                  store.loadEntries(reset: false)
                }
              }
          }

          if store.hasMoreEntries && store.searchText.isEmpty {
            HStack {
              Spacer()
              if store.isLoadingMore {
                ProgressView().controlSize(.small)
              } else {
                Button("加载更多") {
                  store.loadEntries(reset: false)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
              }
              Spacer()
            }
            .padding(.vertical, 8)
            .listRowSeparator(.hidden)
          }
        }
        .listStyle(.inset)
      }
    }
    .navigationTitle(store.selectionTitle)
    .navigationSplitViewColumnWidth(min: 270, ideal: 340, max: 480)
    .toolbar {
      ToolbarItemGroup {
        if store.selection != .unread && store.selection != .starred {
          Toggle(isOn: $settings.showUnreadOnly) {
            Label("仅未读", systemImage: settings.showUnreadOnly ? "circle.inset.filled" : "circle")
          }
          .toggleStyle(.button)
          .help("仅显示未读 (⌘U)")
        }

        Button {
          let target = if case .feed(let id) = store.selection { id } else { nil as String? }
          Task { await store.refreshRemoteFeeds(feedId: target) }
        } label: {
          if store.isRefreshing {
            ProgressView().controlSize(.small)
          } else {
            Label("刷新", systemImage: "arrow.clockwise")
          }
        }
        .disabled(store.isRefreshing)
        .help("刷新订阅源 (⌘R)")

        if store.selection != .starred {
          Button {
            Task { await store.markAllRead() }
          } label: {
            Label("全部已读", systemImage: "checkmark.circle")
          }
          .help("将当前列表全部标为已读 (⇧⌘A)")
        }
      }
    }
  }
}

private struct EntryRowCard: View {
  let row: Row
  let isSelected: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 6) {
        if !row.read {
          Circle()
            .fill(Color.orange)
            .frame(width: 6, height: 6)
        }
        let feedNumericId = Int(row.feeds.id ?? "") ?? 0
        FeedMonogramIcon(feedId: feedNumericId, title: row.feeds.title, size: 14)

        Text(row.feeds.title)
          .font(.caption)
          .foregroundStyle(isSelected ? .primary : .secondary)
          .lineLimit(1)

        Spacer(minLength: 4)

        if row.isStarred {
          Image(systemName: "star.fill")
            .font(.caption2)
            .foregroundStyle(.orange)
        }

        let timeText = ArticleDateFormatter.relative(row.entries.publishedAt)
        if !timeText.isEmpty {
          Text(timeText)
            .font(.caption2)
            .foregroundStyle(isSelected ? .secondary : .tertiary)
            .monospacedDigit()
        }
      }

      Text(row.entries.title)
        .font(.system(size: 13.5, weight: row.read && !isSelected ? .regular : .semibold))
        .foregroundStyle(row.read && !isSelected ? .secondary : .primary)
        .lineLimit(2)

      if let snippet = row.entries.description?.trimmingCharacters(in: .whitespacesAndNewlines),
        !snippet.isEmpty
      {
        Text(snippet)
          .font(.caption)
          .foregroundStyle(isSelected ? .secondary : .tertiary)
          .lineLimit(2)
      }
    }
    .padding(.vertical, 5)
    .contentShape(Rectangle())
  }
}
