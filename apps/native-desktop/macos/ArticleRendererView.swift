import AppKit
import SwiftUI

private enum DragEdge {
  case left
  case right
}

struct ArticleRendererView: View {
  @ObservedObject var store: AppStore
  @ObservedObject var settings: ReaderSettings

  @State private var parsed = ParsedArticle(blocks: [], headings: [])
  @State private var showTOC = false
  @State private var liveDragWidth: CGFloat?
  @State private var dragStartWidth: CGFloat?
  @State private var activeDragEdge: DragEdge?

  private var activeRow: Row? { store.currentRow }
  private var activeTranslation: AIResponse? { store.currentTranslation }
  private var activeSummary: AIResponse? { store.currentSummary }

  private var activeMaxWidth: CGFloat {
    liveDragWidth ?? settings.effectiveMaxWidth
  }

  private var activeHorizontalPadding: CGFloat {
    liveDragWidth != nil ? 24 : settings.effectiveHorizontalPadding
  }

  private var renderHTML: String {
    if let translatedHTML = activeTranslation?.html, !translatedHTML.isEmpty {
      return translatedHTML
    }
    if let content = activeRow?.entries.content, !content.isEmpty {
      return content
    }
    return activeRow?.entries.description ?? ""
  }

  private var parseKey: String {
    guard let row = activeRow else { return "" }
    let bodyKind = row.entries.content != nil ? "full" : "preview"
    let translationKind =
      activeTranslation?.html != nil
      ? "tr:\(store.translationLanguage):\(store.selectedProvider)"
      : "orig"
    return "\(row.id)|\(bodyKind)|\(translationKind)|\(renderHTML.hashValue)"
  }

  var body: some View {
    Group {
      if let row = activeRow {
        GeometryReader { geo in
          let viewportWidth = geo.size.width
          let maxAllowed = min(
            CGFloat(ReaderSettings.maxContentWidth),
            max(CGFloat(ReaderSettings.minContentWidth), viewportWidth - 48))
          let contentWidth = min(
            activeMaxWidth, max(0, viewportWidth - activeHorizontalPadding * 2))
          let leftHandleX = max(8, (viewportWidth - contentWidth) / 2 - 12)
          let rightHandleX = min(viewportWidth - 8, (viewportWidth + contentWidth) / 2 + 12)

          ZStack(alignment: .top) {
            ScrollViewReader { proxy in
              ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                  articleHeader(row)
                  aiToolbar

                  if !store.aiError.isEmpty {
                    aiErrorBanner(store.aiError)
                  }

                  if let summary = activeSummary {
                    aiSummaryCard(summary)
                  }

                  Divider()
                    .padding(.vertical, 2)

                  if store.isLoadingArticle && (row.entries.content?.isEmpty ?? true) {
                    HStack(spacing: 8) {
                      ProgressView().controlSize(.small)
                      Text("正在加载正文…")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 24)
                  } else if parsed.blocks.isEmpty {
                    emptyContentView(row)
                  } else {
                    VStack(alignment: .leading, spacing: max(12, settings.lineSpacing + 6)) {
                      ForEach(parsed.blocks) { block in
                        ArticleBlockView(
                          block: block,
                          settings: settings,
                          imageCache: store.imageCache,
                          onInspectImage: { store.lightboxImage = $0 }
                        )
                      }
                    }
                  }

                  if let urlString = row.entries.url, let url = URL(string: urlString),
                    ["https", "http"].contains(url.scheme?.lowercased() ?? "")
                  {
                    Divider()
                      .padding(.top, 12)
                    HStack {
                      Link(destination: url) {
                        Label("阅读原文", systemImage: "safari")
                      }
                      .buttonStyle(.bordered)
                      Spacer()
                    }
                    .padding(.bottom, 24)
                  } else {
                    Spacer(minLength: 28)
                  }
                }
                .frame(maxWidth: activeMaxWidth, alignment: .leading)
                .padding(.horizontal, activeHorizontalPadding)
                .padding(.top, 20)
                .padding(.bottom, 40)
                .frame(maxWidth: .infinity, alignment: .center)
              }
              .id(row.id)
              .toolbar {
                ToolbarItemGroup(placement: .primaryAction) {
                  if !parsed.headings.isEmpty {
                    Button {
                      showTOC.toggle()
                    } label: {
                      Label("目录", systemImage: "list.bullet.indent")
                    }
                    .help("文章目录")
                    .popover(isPresented: $showTOC, arrowEdge: .bottom) {
                      tocPopover(proxy: proxy)
                    }
                  }

                  Button {
                    store.toggleRead(row.id)
                  } label: {
                    Label(
                      row.read ? "标为未读" : "标为已读",
                      systemImage: row.read ? "circle" : "checkmark.circle.fill")
                  }
                  .help(row.read ? "标为未读 (M)" : "标为已读 (M)")

                  Button {
                    store.toggleStarred(row.id)
                  } label: {
                    Label(
                      row.isStarred ? "取消收藏" : "收藏",
                      systemImage: row.isStarred ? "star.fill" : "star"
                    )
                    .foregroundStyle(row.isStarred ? .orange : .primary)
                  }
                  .help(row.isStarred ? "取消收藏 (S)" : "收藏 (S)")

                  Button {
                    store.openCurrentInBrowser()
                  } label: {
                    Label("浏览器打开", systemImage: "safari")
                  }
                  .disabled(row.entries.url == nil)
                  .help("在默认浏览器打开原文 (O)")

                  Button {
                    store.copyCurrentLink()
                  } label: {
                    Label("复制链接", systemImage: "link")
                  }
                  .disabled(row.entries.url == nil)
                  .help("复制原文链接")

                  ReaderAppearanceButton(settings: settings)
                }
              }
            }

            if viewportWidth >= 500 {
              ArticleWidthResizeHandle(
                edge: .left,
                isDragging: activeDragEdge == .left,
                onDragChanged: { translationX in
                  if dragStartWidth == nil {
                    dragStartWidth = contentWidth
                    activeDragEdge = .left
                  }
                  let start = dragStartWidth ?? contentWidth
                  let next = min(
                    maxAllowed,
                    max(CGFloat(ReaderSettings.minContentWidth), start - translationX * 2))
                  liveDragWidth = next.rounded()
                },
                onDragEnded: {
                  if let final = liveDragWidth {
                    settings.setCustomWidth(Double(final))
                  }
                  liveDragWidth = nil
                  dragStartWidth = nil
                  activeDragEdge = nil
                },
                onDoubleClick: {
                  settings.resetWidth()
                  store.showBanner("已恢复默认正文宽度（780 pt）")
                }
              )
              .frame(height: max(0, geo.size.height - 24))
              .position(x: leftHandleX, y: geo.size.height / 2)

              ArticleWidthResizeHandle(
                edge: .right,
                isDragging: activeDragEdge == .right,
                onDragChanged: { translationX in
                  if dragStartWidth == nil {
                    dragStartWidth = contentWidth
                    activeDragEdge = .right
                  }
                  let start = dragStartWidth ?? contentWidth
                  let next = min(
                    maxAllowed,
                    max(CGFloat(ReaderSettings.minContentWidth), start + translationX * 2))
                  liveDragWidth = next.rounded()
                },
                onDragEnded: {
                  if let final = liveDragWidth {
                    settings.setCustomWidth(Double(final))
                  }
                  liveDragWidth = nil
                  dragStartWidth = nil
                  activeDragEdge = nil
                },
                onDoubleClick: {
                  settings.resetWidth()
                  store.showBanner("已恢复默认正文宽度（780 pt）")
                }
              )
              .frame(height: max(0, geo.size.height - 24))
              .position(x: rightHandleX, y: geo.size.height / 2)
            }

            if let width = liveDragWidth {
              HStack(spacing: 8) {
                Text("\(Int(width)) pt")
                  .font(.subheadline.weight(.semibold).monospacedDigit())
                Text("双击边缘复位")
                  .font(.caption)
                  .foregroundStyle(.secondary)
              }
              .padding(.horizontal, 14)
              .padding(.vertical, 6)
              .background(.regularMaterial, in: Capsule())
              .overlay(
                Capsule()
                  .stroke(Color.primary.opacity(0.08), lineWidth: 1)
              )
              .shadow(color: .black.opacity(0.1), radius: 6, y: 2)
              .padding(.top, 12)
              .allowsHitTesting(false)
              .transition(.opacity)
            }
          }
          .coordinateSpace(name: "articleViewport")
          .animation(.easeOut(duration: 0.12), value: liveDragWidth != nil)
        }
        .task(id: parseKey) {
          parsed = HTMLDocument.parse(renderHTML)
        }
      } else {
        ContentUnavailableView {
          Label("选择一篇文章开始阅读", systemImage: "newspaper")
        } description: {
          Text("支持快捷键：J/K 切换文章 · M 已读 · S 收藏 · O 打开原文")
        }
        .toolbar {
          ToolbarItem(placement: .primaryAction) {
            ReaderAppearanceButton(settings: settings)
          }
        }
      }
    }
    .background(Color(nsColor: .textBackgroundColor))
    .onDisappear { store.cancelTranslation() }
  }

  private func articleHeader(_ row: Row) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      if let raw = row.entries.url, let url = URL(string: raw),
        ["https", "http"].contains(url.scheme?.lowercased() ?? "")
      {
        Link(destination: url) {
          Text(row.entries.title)
            .font(
              .system(
                size: max(22, settings.fontSize * 1.65),
                weight: .bold,
                design: settings.fontStyle.design)
            )
            .foregroundStyle(.primary)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
        }
        .buttonStyle(.plain)
      } else {
        Text(row.entries.title)
          .font(
            .system(
              size: max(22, settings.fontSize * 1.65),
              weight: .bold,
              design: settings.fontStyle.design)
          )
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
      }

      if let translatedTitle = activeTranslation?.title,
        !translatedTitle.isEmpty,
        translatedTitle != row.entries.title
      {
        Text(translatedTitle)
          .font(
            .system(
              size: max(17, settings.fontSize * 1.2),
              weight: .medium,
              design: settings.fontStyle.design)
          )
          .foregroundStyle(.secondary)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
      }

      HStack(spacing: 10) {
        let feedNumericId = Int(row.feeds.id ?? "") ?? 0
        FeedMonogramIcon(feedId: feedNumericId, title: row.feeds.title, size: 18)

        Text(row.feeds.title)
          .font(.subheadline.weight(.medium))
          .foregroundStyle(.secondary)

        if let author = row.entries.author, !author.isEmpty {
          Label(author, systemImage: "person")
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }

        let dateText = ArticleDateFormatter.full(row.entries.publishedAt)
        if !dateText.isEmpty {
          Label(dateText, systemImage: "calendar")
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .monospacedDigit()
        }

        Spacer()
      }
      .padding(.top, 2)
    }
  }

  private var translationButtonTitle: String {
    if store.aiRunningAction == "translation" { return "停止翻译" }
    return activeTranslation != nil ? "收起译文" : "对照翻译"
  }

  private var aiToolbar: some View {
    HStack(spacing: 8) {
      HStack(spacing: 0) {
        Button {
          store.toggleSummary()
        } label: {
          HStack(spacing: 5) {
            if store.aiRunningAction == "summary" {
              ProgressView().controlSize(.mini)
            } else {
              Image(systemName: "sparkles")
            }
            Text(activeSummary != nil ? "收起摘要" : "摘要")
              .lineLimit(1)
          }
          .padding(.horizontal, 8)
          .padding(.vertical, 4)
        }
        .buttonStyle(.plain)
        .disabled(store.aiRunningAction != nil && store.aiRunningAction != "summary")

        Divider().frame(height: 16)

        Menu {
          ForEach(store.availableLanguages, id: \.code) { item in
            Button {
              Task { await store.changeAILanguage(action: "summary", language: item.code) }
            } label: {
              if store.summaryLanguage == item.code {
                Label(item.label, systemImage: "checkmark")
              } else {
                Text(item.label)
              }
            }
          }
        } label: {
          Text(store.languageLabel(store.summaryLanguage))
            .font(.caption)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 7)
            .padding(.vertical, 4)
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
      }
      .background(
        RoundedRectangle(cornerRadius: 7, style: .continuous)
          .fill(activeSummary != nil ? Color.orange.opacity(0.14) : Color.primary.opacity(0.055))
      )
      .overlay(
        RoundedRectangle(cornerRadius: 7, style: .continuous)
          .stroke(
            activeSummary != nil ? Color.orange.opacity(0.45) : Color.primary.opacity(0.08),
            lineWidth: 1)
      )

      HStack(spacing: 0) {
        Button {
          store.toggleTranslation()
        } label: {
          HStack(spacing: 5) {
            if store.aiRunningAction == "translation" {
              ProgressView().controlSize(.mini)
            } else {
              Image(systemName: "character.book.closed")
            }
            Text(translationButtonTitle)
              .lineLimit(1)
            if let response = activeTranslation, response.done == false,
              let count = response.translatedCount, let total = response.total
            {
              Text("\(count)/\(total)")
                .font(.caption2)
                .foregroundStyle(.secondary)
                .monospacedDigit()
            }
          }
          .padding(.horizontal, 8)
          .padding(.vertical, 4)
        }
        .buttonStyle(.plain)
        .disabled(store.aiRunningAction != nil && store.aiRunningAction != "translation")

        if activeTranslation?.done == false && store.aiRunningAction == nil {
          Button("继续翻译") { store.continueTranslation() }
            .padding(.trailing, 8)
        }

        Divider().frame(height: 16)

        Menu {
          ForEach(store.availableLanguages, id: \.code) { item in
            Button {
              Task { await store.changeAILanguage(action: "translation", language: item.code) }
            } label: {
              if store.translationLanguage == item.code {
                Label(item.label, systemImage: "checkmark")
              } else {
                Text(item.label)
              }
            }
          }
        } label: {
          Text(store.languageLabel(store.translationLanguage))
            .font(.caption)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 7)
            .padding(.vertical, 4)
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
      }
      .background(
        RoundedRectangle(cornerRadius: 7, style: .continuous)
          .fill(
            activeTranslation != nil ? Color.orange.opacity(0.14) : Color.primary.opacity(0.055))
      )
      .overlay(
        RoundedRectangle(cornerRadius: 7, style: .continuous)
          .stroke(
            activeTranslation != nil ? Color.orange.opacity(0.45) : Color.primary.opacity(0.08),
            lineWidth: 1)
      )

      if !store.aiProviders.isEmpty {
        Menu {
          ForEach(store.aiProviders) { provider in
            Button {
              Task { await store.changeAIProvider(provider.id) }
            } label: {
              let title = provider.configured ? provider.label : "\(provider.label)（未配置）"
              if store.selectedProvider == provider.id {
                Label(title, systemImage: "checkmark")
              } else {
                Text(title)
              }
            }
          }
        } label: {
          HStack(spacing: 4) {
            Text(store.activeProviderLabel)
              .font(.caption.weight(.medium))
          }
          .foregroundStyle(.secondary)
          .padding(.horizontal, 9)
          .padding(.vertical, 5)
          .background(
            RoundedRectangle(cornerRadius: 7, style: .continuous)
              .fill(Color.primary.opacity(0.055))
          )
          .overlay(
            RoundedRectangle(cornerRadius: 7, style: .continuous)
              .stroke(Color.primary.opacity(0.08), lineWidth: 1)
          )
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
      }

      Spacer()
    }
    .font(.subheadline)
  }

  private func aiErrorBanner(_ message: String) -> some View {
    HStack(spacing: 8) {
      Image(systemName: "exclamationmark.triangle.fill")
        .foregroundStyle(.orange)
      Text(message)
        .font(.subheadline)
        .foregroundStyle(.primary)
      Spacer()
      Button {
        store.aiError = ""
      } label: {
        Image(systemName: "xmark")
          .font(.caption)
      }
      .buttonStyle(.plain)
    }
    .padding(10)
    .background(
      RoundedRectangle(cornerRadius: 8, style: .continuous)
        .fill(Color.orange.opacity(0.1))
    )
  }

  private func aiSummaryCard(_ summary: AIResponse) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        Label("AI 摘要", systemImage: "sparkles")
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(.orange)
        if summary.cached {
          Text("已缓存")
            .font(.caption2)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Capsule().fill(Color.primary.opacity(0.07)))
        }
        Spacer()
        Button {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(summary.text, forType: .string)
          store.showBanner("已复制摘要")
        } label: {
          Image(systemName: "doc.on.doc")
            .font(.caption)
        }
        .buttonStyle(.plain)
        .help("复制摘要")
      }
      Text(summary.text)
        .font(.system(size: max(13, settings.fontSize - 1), design: settings.fontStyle.design))
        .lineSpacing(max(4, settings.lineSpacing - 1))
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
    }
    .padding(14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .fill(Color.orange.opacity(0.07))
    )
    .overlay(
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .stroke(Color.orange.opacity(0.22), lineWidth: 1)
    )
  }

  private func emptyContentView(_ row: Row) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("该文章未提供正文内容。")
        .foregroundStyle(.secondary)
      if let raw = row.entries.url, let url = URL(string: raw),
        ["https", "http"].contains(url.scheme?.lowercased() ?? "")
      {
        Link(destination: url) {
          Label("在浏览器中查看原文", systemImage: "safari")
        }
        .buttonStyle(.borderedProminent)
      }
    }
    .padding(.vertical, 24)
  }

  private func tocPopover(proxy: ScrollViewProxy) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text("文章目录")
        .font(.headline)
        .padding(.horizontal, 12)
        .padding(.top, 10)
      Divider()
      ScrollView {
        VStack(alignment: .leading, spacing: 2) {
          ForEach(parsed.headings) { item in
            Button {
              showTOC = false
              withAnimation(.easeInOut(duration: 0.25)) {
                proxy.scrollTo(item.id, anchor: .top)
              }
            } label: {
              Text(item.title)
                .font(.subheadline)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.leading, CGFloat(max(0, item.level - 1)) * 12)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
          }
        }
        .padding(.vertical, 6)
      }
    }
    .frame(width: 280)
    .frame(maxHeight: 380)
  }
}

private struct ArticleBlockView: View {
  let block: ArticleBlock
  @ObservedObject var settings: ReaderSettings
  @ObservedObject var imageCache: AuthenticatedImageCache
  var onInspectImage: (LightboxImageItem) -> Void

  var body: some View {
    switch block {
    case .heading(let id, let level, let inlines, let translation):
      VStack(alignment: .leading, spacing: 6) {
        Text(
          HTMLDocument.attributedString(
            from: inlines,
            fontSize: headingSize(level),
            fontDesign: settings.fontStyle.design,
            baseBold: true)
        )
        .lineSpacing(max(3, settings.lineSpacing * 0.6))
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, level <= 2 ? 10 : 6)

        if let translation, !translation.isEmpty {
          TranslationLineView(text: translation, settings: settings, isHeading: true)
        }
      }
      .id(id)

    case .paragraph(_, let inlines, let translation):
      VStack(alignment: .leading, spacing: 6) {
        Text(
          HTMLDocument.attributedString(
            from: inlines,
            fontSize: settings.fontSize,
            fontDesign: settings.fontStyle.design)
        )
        .lineSpacing(settings.lineSpacing)
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)

        if let translation, !translation.isEmpty {
          TranslationLineView(text: translation, settings: settings, isHeading: false)
        }
      }

    case .translation(_, let text, _):
      TranslationLineView(text: text, settings: settings, isHeading: false)

    case .image(_, let url, let alt, let caption):
      RemoteArticleImage(
        url: url,
        alt: alt,
        caption: caption,
        cache: imageCache,
        onInspect: onInspectImage
      )
      .padding(.vertical, 4)

    case .codeBlock(_, let language, let code):
      CodeBlockCardView(language: language, code: code, fontSize: settings.fontSize)

    case .blockquote(_, let children):
      HStack(alignment: .top, spacing: 12) {
        RoundedRectangle(cornerRadius: 2)
          .fill(Color.orange.opacity(0.55))
          .frame(width: 3)
        VStack(alignment: .leading, spacing: 10) {
          ForEach(children) { child in
            ArticleBlockView(
              block: child,
              settings: settings,
              imageCache: imageCache,
              onInspectImage: onInspectImage)
          }
        }
        .foregroundStyle(.secondary)
      }
      .padding(.vertical, 4)

    case .list(_, let ordered, let items):
      VStack(alignment: .leading, spacing: 8) {
        ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(ordered ? "\(index + 1)." : "•")
              .font(
                .system(
                  size: settings.fontSize, weight: .semibold, design: settings.fontStyle.design)
              )
              .foregroundStyle(.secondary)
              .frame(minWidth: ordered ? 22 : 12, alignment: .trailing)

            VStack(alignment: .leading, spacing: 6) {
              ForEach(item.blocks) { child in
                ArticleBlockView(
                  block: child,
                  settings: settings,
                  imageCache: imageCache,
                  onInspectImage: onInspectImage)
              }
            }
          }
        }
      }
      .padding(.leading, 4)

    case .table(_, let headers, let rows):
      ArticleTableView(headers: headers, rows: rows, settings: settings)

    case .divider:
      Divider()
        .padding(.vertical, 6)
    }
  }

  private func headingSize(_ level: Int) -> Double {
    switch level {
    case 1: return settings.fontSize * 1.48
    case 2: return settings.fontSize * 1.32
    case 3: return settings.fontSize * 1.18
    case 4: return settings.fontSize * 1.08
    default: return settings.fontSize * 1.02
    }
  }
}

private struct TranslationLineView: View {
  let text: String
  @ObservedObject var settings: ReaderSettings
  let isHeading: Bool

  var body: some View {
    HStack(alignment: .top, spacing: 10) {
      RoundedRectangle(cornerRadius: 1.5)
        .fill(Color.orange.opacity(0.4))
        .frame(width: 2.5)
      Text(text)
        .font(
          .system(
            size: isHeading ? max(15, settings.fontSize * 1.05) : max(13, settings.fontSize - 0.5),
            weight: isHeading ? .medium : .regular,
            design: settings.fontStyle.design)
        )
        .foregroundStyle(.secondary)
        .lineSpacing(max(4, settings.lineSpacing - 1))
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
    }
    .padding(.vertical, 2)
  }
}

private struct CodeBlockCardView: View {
  let language: String?
  let code: String
  let fontSize: Double
  @State private var copied = false

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack {
        Text((language?.isEmpty == false ? language! : "CODE").uppercased())
          .font(.caption2.weight(.semibold))
          .foregroundStyle(.secondary)
        Spacer()
        Button {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(code, forType: .string)
          copied = true
          Task {
            try? await Task.sleep(for: .seconds(1.5))
            copied = false
          }
        } label: {
          Label(copied ? "已复制" : "复制", systemImage: copied ? "checkmark" : "doc.on.doc")
            .font(.caption)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.secondary)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 7)
      .background(Color.primary.opacity(0.05))

      ScrollView(.horizontal, showsIndicators: true) {
        Text(code)
          .font(.system(size: max(12, fontSize - 2), design: .monospaced))
          .textSelection(.enabled)
          .padding(12)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    .background(Color.primary.opacity(0.035))
    .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 9, style: .continuous)
        .stroke(Color.primary.opacity(0.09), lineWidth: 1)
    )
  }
}

private struct ArticleWidthResizeHandle: View {
  let edge: DragEdge
  let isDragging: Bool
  let onDragChanged: (CGFloat) -> Void
  let onDragEnded: () -> Void
  let onDoubleClick: () -> Void

  @State private var isHovering = false
  @State private var cursorPushed = false

  private var isVisible: Bool { isHovering || isDragging }

  var body: some View {
    ZStack {
      Rectangle()
        .fill(isDragging ? Color.orange.opacity(0.6) : Color.primary.opacity(0.08))
        .frame(width: isDragging ? 2 : 1)

      Capsule()
        .fill(isDragging ? Color.orange : Color.secondary.opacity(0.35))
        .frame(width: isDragging ? 4 : 3, height: isDragging ? 72 : 56)
    }
    .opacity(isVisible ? 1 : 0)
    .frame(width: 18)
    .contentShape(Rectangle())
    .onHover { hovering in
      isHovering = hovering
      updateCursor()
    }
    .onChange(of: isDragging) { _, _ in
      updateCursor()
    }
    .gesture(
      DragGesture(minimumDistance: 1, coordinateSpace: .named("articleViewport"))
        .onChanged { value in
          onDragChanged(value.translation.width)
        }
        .onEnded { _ in
          onDragEnded()
        }
    )
    .onTapGesture(count: 2) {
      onDoubleClick()
    }
    .onDisappear {
      popCursorIfNeeded()
    }
    .animation(.easeInOut(duration: 0.14), value: isVisible)
    .help("拖拽调整正文宽度，双击恢复默认")
    .accessibilityHidden(true)
  }

  private func updateCursor() {
    if isHovering || isDragging {
      if !cursorPushed {
        NSCursor.resizeLeftRight.push()
        cursorPushed = true
      }
    } else {
      popCursorIfNeeded()
    }
  }

  private func popCursorIfNeeded() {
    if cursorPushed {
      NSCursor.pop()
      cursorPushed = false
    }
  }
}

private struct ArticleTableView: View {
  let headers: [[InlineNode]]
  let rows: [[[InlineNode]]]
  @ObservedObject var settings: ReaderSettings

  private var columnCount: Int {
    max(headers.count, rows.map(\.count).max() ?? 0)
  }

  var body: some View {
    if columnCount > 0 {
      ScrollView(.horizontal, showsIndicators: true) {
        Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
          if !headers.isEmpty {
            GridRow {
              ForEach(0..<columnCount, id: \.self) { col in
                let cell = col < headers.count ? headers[col] : []
                Text(
                  HTMLDocument.attributedString(
                    from: cell,
                    fontSize: max(13, settings.fontSize - 1),
                    fontDesign: settings.fontStyle.design,
                    baseBold: true)
                )
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(minWidth: 100, maxWidth: 280, alignment: .leading)
                .background(Color.primary.opacity(0.06))
                .textSelection(.enabled)
              }
            }
            Divider()
          }

          ForEach(Array(rows.enumerated()), id: \.offset) { rowIndex, row in
            GridRow {
              ForEach(0..<columnCount, id: \.self) { col in
                let cell = col < row.count ? row[col] : []
                Text(
                  HTMLDocument.attributedString(
                    from: cell,
                    fontSize: max(13, settings.fontSize - 1),
                    fontDesign: settings.fontStyle.design)
                )
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .frame(minWidth: 100, maxWidth: 280, alignment: .leading)
                .background(rowIndex.isMultiple(of: 2) ? Color.clear : Color.primary.opacity(0.025))
                .textSelection(.enabled)
              }
            }
            if rowIndex < rows.count - 1 {
              Divider()
            }
          }
        }
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 8, style: .continuous)
            .stroke(Color.primary.opacity(0.1), lineWidth: 1)
        )
      }
    }
  }
}
