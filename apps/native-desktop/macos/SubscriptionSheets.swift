import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct AddSubscriptionSheet: View {
  @ObservedObject var store: AppStore
  @Environment(\.dismiss) private var dismiss

  @State private var url = ""
  @State private var title = ""
  @State private var category = ""
  @State private var busy = false
  @State private var error = ""

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      Text("添加订阅源")
        .font(.headline)

      Form {
        TextField("RSS / Atom 地址", text: $url, prompt: Text("https://example.com/feed.xml"))
        TextField("自定义名称（可选）", text: $title)
        TextField("分类（可选）", text: $category)

        if !store.existingCategories.isEmpty {
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
              ForEach(store.existingCategories, id: \.self) { existing in
                Button(existing) {
                  category = existing
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
              }
            }
          }
        }
      }
      .formStyle(.grouped)
      .frame(minHeight: store.existingCategories.isEmpty ? 150 : 210)

      if !error.isEmpty {
        Text(error)
          .font(.caption)
          .foregroundStyle(.red)
      }

      HStack {
        Spacer()
        Button("取消") { dismiss() }
          .keyboardShortcut(.cancelAction)
        Button("订阅") {
          submit()
        }
        .buttonStyle(.borderedProminent)
        .keyboardShortcut(.defaultAction)
        .disabled(busy || url.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
    }
    .padding(20)
    .frame(width: 440, height: store.existingCategories.isEmpty ? 280 : 350)
  }

  private func submit() {
    busy = true
    error = ""
    Task {
      defer { busy = false }
      do {
        try await store.addSubscription(url: url, title: title, category: category)
        dismiss()
      } catch Failure.conflict {
        error = "已经订阅过该地址"
      } catch let Failure.server(message) {
        error = message
      } catch {
        self.error = "订阅失败，请检查地址和网络连接"
      }
    }
  }
}

struct EditSubscriptionSheet: View {
  let feed: FeedSummary
  @ObservedObject var store: AppStore
  @Environment(\.dismiss) private var dismiss

  @State private var title: String
  @State private var category: String
  @State private var busy = false
  @State private var error = ""
  @State private var confirmDelete = false

  init(feed: FeedSummary, store: AppStore) {
    self.feed = feed
    self.store = store
    _title = State(initialValue: feed.title)
    _category = State(initialValue: feed.category)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      Text("编辑订阅源")
        .font(.headline)

      Form {
        LabeledContent("地址") {
          Text(feed.url)
            .font(.caption)
            .foregroundStyle(.secondary)
            .textSelection(.enabled)
            .lineLimit(2)
        }
        TextField("名称", text: $title)
        TextField("分类", text: $category)

        if !store.existingCategories.isEmpty {
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
              ForEach(store.existingCategories, id: \.self) { existing in
                Button(existing) {
                  category = existing
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
              }
            }
          }
        }

        if let lastError = feed.error, !lastError.isEmpty {
          LabeledContent("最近错误") {
            Text(lastError)
              .font(.caption)
              .foregroundStyle(.orange)
              .textSelection(.enabled)
          }
        }
      }
      .formStyle(.grouped)
      .frame(minHeight: store.existingCategories.isEmpty ? 150 : 210)

      if !error.isEmpty {
        Text(error)
          .font(.caption)
          .foregroundStyle(.red)
      }

      HStack {
        Button("取消订阅…", role: .destructive) {
          confirmDelete = true
        }
        Spacer()
        Button("取消") { dismiss() }
          .keyboardShortcut(.cancelAction)
        Button("保存") {
          save()
        }
        .buttonStyle(.borderedProminent)
        .keyboardShortcut(.defaultAction)
        .disabled(busy || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
    }
    .padding(20)
    .frame(
      width: 460,
      height: store.existingCategories.isEmpty && (feed.error?.isEmpty ?? true) ? 310 : 390
    )
    .confirmationDialog("确认取消订阅「\(feed.title)」？", isPresented: $confirmDelete) {
      Button("取消订阅", role: .destructive) {
        dismiss()
        Task { await store.deleteSubscription(feedId: feed.feedId) }
      }
      Button("保留", role: .cancel) {}
    } message: {
      Text("取消订阅将同时删除该源的所有文章、收藏和 AI 缓存。")
    }
  }

  private func save() {
    busy = true
    error = ""
    Task {
      defer { busy = false }
      do {
        try await store.updateSubscription(feedId: feed.feedId, title: title, category: category)
        dismiss()
      } catch let Failure.server(message) {
        error = message
      } catch {
        self.error = "保存失败，请重试"
      }
    }
  }
}

struct ImageLightboxSheet: View {
  let item: LightboxImageItem
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    VStack(spacing: 12) {
      HStack {
        Text(item.alt.isEmpty ? "图片预览" : item.alt)
          .font(.headline)
          .lineLimit(1)
        Spacer()
        Button {
          saveImage()
        } label: {
          Label("保存图片…", systemImage: "square.and.arrow.down")
        }
        .buttonStyle(.bordered)
        .controlSize(.small)

        Button("关闭") { dismiss() }
          .keyboardShortcut(.cancelAction)
      }

      Image(nsImage: item.image)
        .resizable()
        .aspectRatio(contentMode: .fit)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
    .padding(16)
    .frame(minWidth: 680, idealWidth: 920, minHeight: 480, idealHeight: 680)
  }

  private func saveImage() {
    let panel = NSSavePanel()
    panel.allowedContentTypes = [.png]
    panel.nameFieldStringValue = "image.png"
    if panel.runModal() == .OK, let url = panel.url,
      let tiff = item.image.tiffRepresentation,
      let rep = NSBitmapImageRep(data: tiff),
      let png = rep.representation(using: .png, properties: [:])
    {
      try? png.write(to: url, options: .atomic)
    }
  }
}
