import AppKit
import SwiftUI

struct LightboxImageItem: Identifiable, Equatable {
  let id: String
  let url: String
  let alt: String
  let image: NSImage

  static func == (lhs: LightboxImageItem, rhs: LightboxImageItem) -> Bool {
    lhs.id == rhs.id && lhs.url == rhs.url && lhs.alt == rhs.alt
  }
}

@MainActor
final class AuthenticatedImageCache: ObservableObject {
  private let cache = NSCache<NSString, NSImage>()
  private var inFlight: [String: Task<NSImage, Error>] = [:]
  private weak var reader: Reader?

  init(reader: Reader) {
    self.reader = reader
    cache.countLimit = 120
    cache.totalCostLimit = 160 * 1024 * 1024
  }

  func cachedImage(for url: String) -> NSImage? {
    cache.object(forKey: url as NSString)
  }

  func clear() {
    cache.removeAllObjects()
    for task in inFlight.values { task.cancel() }
    inFlight.removeAll()
  }

  func loadImage(for url: String) async throws -> NSImage {
    if let existing = cachedImage(for: url) { return existing }
    if let task = inFlight[url] { return try await task.value }
    guard let reader else { throw Failure.response }

    let task = Task<NSImage, Error> { @MainActor in
      let data = try await reader.fetchImageData(url)
      guard let image = NSImage(data: data) else { throw Failure.response }
      return image
    }
    inFlight[url] = task
    defer { inFlight.removeValue(forKey: url) }

    let image = try await task.value
    let cost = Int(image.size.width * image.size.height * 4)
    cache.setObject(image, forKey: url as NSString, cost: max(1, cost))
    return image
  }
}

struct RemoteArticleImage: View {
  let url: String
  let alt: String
  let caption: String?
  @ObservedObject var cache: AuthenticatedImageCache
  var onInspect: ((LightboxImageItem) -> Void)?

  @State private var image: NSImage?
  @State private var isLoading = false
  @State private var failed = false

  var body: some View {
    VStack(alignment: .center, spacing: 6) {
      if let image {
        Image(nsImage: image)
          .resizable()
          .aspectRatio(contentMode: .fit)
          .frame(
            maxWidth: image.size.width > 0 ? image.size.width : .infinity,
            maxHeight: 680
          )
          .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
          .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
              .stroke(Color.primary.opacity(0.08), lineWidth: 1)
          )
          .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
          .onTapGesture {
            onInspect?(LightboxImageItem(id: url, url: url, alt: alt, image: image))
          }
          .help(alt.isEmpty ? "点击查看大图" : "\(alt)（点击查看大图）")
      } else if failed {
        HStack(spacing: 10) {
          Image(systemName: "photo.badge.exclamationmark")
            .foregroundStyle(.secondary)
          Text(alt.isEmpty ? "图片加载失败" : alt)
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(2)
          Button("重试") {
            Task { await fetch() }
          }
          .buttonStyle(.bordered)
          .controlSize(.small)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity)
        .background(Color.primary.opacity(0.04))
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
      } else {
        RoundedRectangle(cornerRadius: 10, style: .continuous)
          .fill(Color.primary.opacity(0.045))
          .frame(maxWidth: .infinity)
          .frame(height: 180)
          .overlay {
            if isLoading {
              ProgressView().controlSize(.small)
            } else {
              Image(systemName: "photo")
                .font(.title2)
                .foregroundStyle(.tertiary)
            }
          }
      }

      if let caption, !caption.isEmpty {
        Text(caption)
          .font(.caption)
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
          .textSelection(.enabled)
          .frame(maxWidth: .infinity)
      }
    }
    .frame(maxWidth: .infinity)
    .task(id: url) {
      if let cached = cache.cachedImage(for: url) {
        image = cached
        failed = false
        return
      }
      await fetch()
    }
  }

  private func fetch() async {
    isLoading = true
    failed = false
    defer { isLoading = false }
    do {
      image = try await cache.loadImage(for: url)
    } catch {
      if !Task.isCancelled { failed = true }
    }
  }
}

struct FeedMonogramIcon: View {
  let feedId: Int
  let title: String
  var size: CGFloat = 18

  private static let palette: [Color] = [
    Color(red: 0xF5 / 255.0, green: 0x76 / 255.0, blue: 0x39 / 255.0),
    Color(red: 0x22 / 255.0, green: 0x6C / 255.0, blue: 0xDC / 255.0),
    Color(red: 0x28 / 255.0, green: 0x8A / 255.0, blue: 0x75 / 255.0),
    Color(red: 0x8B / 255.0, green: 0x5A / 255.0, blue: 0xB5 / 255.0),
    Color(red: 0xDE / 255.0, green: 0x50 / 255.0, blue: 0x5A / 255.0),
    Color(red: 0x4B / 255.0, green: 0x57 / 255.0, blue: 0x6E / 255.0),
  ]

  private var color: Color {
    let idx = abs(feedId) % Self.palette.count
    return Self.palette[idx]
  }

  private var letter: String {
    guard let first = title.trimmingCharacters(in: .whitespacesAndNewlines).first else {
      return "F"
    }
    return String(first).uppercased()
  }

  var body: some View {
    RoundedRectangle(cornerRadius: max(3, size * 0.25), style: .continuous)
      .fill(color)
      .frame(width: size, height: size)
      .overlay {
        Text(letter)
          .font(.system(size: size * 0.56, weight: .bold, design: .rounded))
          .foregroundStyle(.white)
      }
      .accessibilityHidden(true)
  }
}
