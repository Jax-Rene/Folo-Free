import Foundation
import SwiftUI

enum InlineNode: Equatable, Sendable {
  case text(String)
  case strong([InlineNode])
  case emphasis([InlineNode])
  case strikethrough([InlineNode])
  case underline([InlineNode])
  case code(String)
  case link(url: String, children: [InlineNode])
  case lineBreak

  var plainText: String {
    switch self {
    case .text(let value), .code(let value):
      return value
    case .strong(let children), .emphasis(let children), .strikethrough(let children),
      .underline(let children):
      return children.map(\.plainText).joined()
    case .link(_, let children):
      return children.map(\.plainText).joined()
    case .lineBreak:
      return "\n"
    }
  }
}

struct ListItemBlock: Identifiable, Equatable, Sendable {
  let id: String
  let blocks: [ArticleBlock]
}

enum ArticleBlock: Identifiable, Equatable, Sendable {
  case heading(id: String, level: Int, inlines: [InlineNode], translation: String?)
  case paragraph(id: String, inlines: [InlineNode], translation: String?)
  case translation(id: String, text: String, language: String)
  case image(id: String, url: String, alt: String, caption: String?)
  case codeBlock(id: String, language: String?, code: String)
  case blockquote(id: String, blocks: [ArticleBlock])
  case list(id: String, ordered: Bool, items: [ListItemBlock])
  case table(id: String, headers: [[InlineNode]], rows: [[[InlineNode]]])
  case divider(id: String)

  var id: String {
    switch self {
    case .heading(let id, _, _, _),
      .paragraph(let id, _, _),
      .translation(let id, _, _),
      .image(let id, _, _, _),
      .codeBlock(let id, _, _),
      .blockquote(let id, _),
      .list(let id, _, _),
      .table(let id, _, _),
      .divider(let id):
      return id
    }
  }
}

struct HeadingItem: Identifiable, Equatable, Sendable {
  let id: String
  let level: Int
  let title: String
}

struct ParsedArticle: Equatable, Sendable {
  let blocks: [ArticleBlock]
  let headings: [HeadingItem]
}

enum HTMLDocument {
  private static let voidTags: Set<String> = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
    "track", "wbr",
  ]

  private static let ignoredTags: Set<String> = [
    "script", "style", "noscript", "svg", "template", "head",
  ]

  private static let namedEntities: [String: String] = [
    "amp": "&",
    "lt": "<",
    "gt": ">",
    "quot": "\"",
    "apos": "'",
    "nbsp": "\u{00A0}",
    "mdash": "\u{2014}",
    "ndash": "\u{2013}",
    "hellip": "\u{2026}",
    "copy": "\u{00A9}",
    "reg": "\u{00AE}",
    "trade": "\u{2122}",
    "ldquo": "\u{201C}",
    "rdquo": "\u{201D}",
    "lsquo": "\u{2018}",
    "rsquo": "\u{2019}",
    "bull": "\u{2022}",
    "middot": "\u{00B7}",
    "times": "\u{00D7}",
    "divide": "\u{00F7}",
    "rarr": "\u{2192}",
    "larr": "\u{2190}",
    "uarr": "\u{2191}",
    "darr": "\u{2193}",
    "plusmn": "\u{00B1}",
    "laquo": "\u{00AB}",
    "raquo": "\u{00BB}",
    "ensp": "\u{2002}",
    "emsp": "\u{2003}",
    "thinsp": "\u{2009}",
  ]

  private enum Token {
    case open(name: String, attributes: [String: String], selfClosing: Bool)
    case close(name: String)
    case text(String)
  }

  private final class DOMNode {
    let tag: String?
    let attributes: [String: String]
    var text: String?
    var children: [DOMNode] = []

    init(tag: String?, attributes: [String: String] = [:], text: String? = nil) {
      self.tag = tag
      self.attributes = attributes
      self.text = text
    }

    var isTranslationSpan: Bool {
      tag == "span" && attributes["lang"] != nil && attributes["dir"] == "auto"
    }

    var rawText: String {
      if let text { return text }
      return children.map(\.rawText).joined()
    }

    var originalText: String {
      if let text { return text }
      if isTranslationSpan { return "" }
      return children.map(\.originalText).joined()
    }

    var preformattedText: String {
      if let text { return text }
      if tag == "br" { return "\n" }
      return children.map(\.preformattedText).joined()
    }
  }

  static func decodeEntities(_ input: String) -> String {
    guard input.contains("&") else { return input }
    var result = ""
    result.reserveCapacity(input.count)
    var index = input.startIndex
    while index < input.endIndex {
      let ch = input[index]
      if ch == "&", let semicolon = input[index...].firstIndex(of: ";") {
        let distance = input.distance(from: index, to: semicolon)
        if distance >= 2 && distance <= 12 {
          let entity = String(input[input.index(after: index)..<semicolon])
          if let decoded = decodeSingleEntity(entity) {
            result.append(decoded)
            index = input.index(after: semicolon)
            continue
          }
        }
      }
      result.append(ch)
      index = input.index(after: index)
    }
    return result
  }

  private static func decodeSingleEntity(_ entity: String) -> String? {
    if entity.hasPrefix("#x") || entity.hasPrefix("#X") {
      let hex = entity.dropFirst(2)
      guard let value = UInt32(hex, radix: 16), let scalar = UnicodeScalar(value) else {
        return nil
      }
      return String(scalar)
    }
    if entity.hasPrefix("#") {
      let dec = entity.dropFirst()
      guard let value = UInt32(dec, radix: 10), let scalar = UnicodeScalar(value) else {
        return nil
      }
      return String(scalar)
    }
    return namedEntities[entity.lowercased()]
  }

  static func parse(_ html: String) -> ParsedArticle {
    let tokens = tokenize(html)
    let root = buildDOM(from: tokens)
    var builder = ArticleBuilder()
    builder.parseBlocks(root.children, depth: 0)
    return ParsedArticle(blocks: builder.blocks, headings: builder.headings)
  }

  private static func tokenize(_ html: String) -> [Token] {
    var tokens: [Token] = []
    let chars = Array(html)
    let count = chars.count
    var i = 0
    var textStart = 0
    var ignoredTag: String?

    func flushText(upTo end: Int) {
      guard end > textStart else { return }
      let raw = String(chars[textStart..<end])
      if ignoredTag == nil {
        tokens.append(.text(raw))
      }
    }

    while i < count {
      if chars[i] != "<" {
        i += 1
        continue
      }

      // HTML comment <!-- ... -->
      if i + 3 < count && chars[i + 1] == "!" && chars[i + 2] == "-" && chars[i + 3] == "-" {
        flushText(upTo: i)
        i += 4
        while i + 2 < count && !(chars[i] == "-" && chars[i + 1] == "-" && chars[i + 2] == ">") {
          i += 1
        }
        i = min(count, i + 3)
        textStart = i
        continue
      }

      // Declarations like <!DOCTYPE ...> or <?xml ...?>
      if i + 1 < count && (chars[i + 1] == "!" || chars[i + 1] == "?") {
        flushText(upTo: i)
        while i < count && chars[i] != ">" { i += 1 }
        i = min(count, i + 1)
        textStart = i
        continue
      }

      // Parse tag
      guard i + 1 < count else {
        i += 1
        continue
      }

      let isClosing = chars[i + 1] == "/"
      var nameStart = isClosing ? i + 2 : i + 1
      while nameStart < count && chars[nameStart].isWhitespace { nameStart += 1 }

      guard nameStart < count, chars[nameStart].isASCII, chars[nameStart].isLetter else {
        i += 1
        continue
      }

      var j = nameStart
      while j < count
        && (chars[j].isLetter || chars[j].isNumber || chars[j] == "-" || chars[j] == ":")
      {
        j += 1
      }
      let name = String(chars[nameStart..<j]).lowercased()

      // Find closing '>' respecting quotes
      var quote: Character?
      var k = j
      while k < count {
        let c = chars[k]
        if let q = quote {
          if c == q { quote = nil }
        } else if c == "\"" || c == "'" {
          quote = c
        } else if c == ">" {
          break
        }
        k += 1
      }
      guard k < count else {
        // Malformed unclosed tag; treat as text
        i += 1
        continue
      }

      let attrChars = Array(chars[j..<k])
      if let activeIgnored = ignoredTag {
        if isClosing && name == activeIgnored {
          ignoredTag = nil
          textStart = k + 1
        }
        i = k + 1
        continue
      }

      flushText(upTo: i)

      if isClosing {
        tokens.append(.close(name: name))
      } else {
        var (attrs, selfClosing) = parseAttributes(attrChars)
        if voidTags.contains(name) { selfClosing = true }
        if ignoredTags.contains(name) && !selfClosing {
          ignoredTag = name
        } else if !ignoredTags.contains(name) {
          tokens.append(.open(name: name, attributes: attrs, selfClosing: selfClosing))
        }
        _ = attrs.count
      }

      i = k + 1
      textStart = i
    }

    flushText(upTo: count)
    return tokens
  }

  private static func parseAttributes(_ chars: [Character]) -> ([String: String], Bool) {
    var attrs: [String: String] = [:]
    let count = chars.count
    var i = 0
    var selfClosing = false

    while i < count {
      while i < count && chars[i].isWhitespace { i += 1 }
      guard i < count else { break }
      if chars[i] == "/" {
        if i + 1 == count {
          selfClosing = true
          break
        }
        let rest = chars[(i + 1)...].allSatisfy(\.isWhitespace)
        if rest {
          selfClosing = true
          break
        }
        i += 1
        continue
      }

      let nameStart = i
      while i < count && !chars[i].isWhitespace && chars[i] != "=" && chars[i] != "/" { i += 1 }
      let attrName = String(chars[nameStart..<i]).lowercased()
      guard !attrName.isEmpty else {
        i += 1
        continue
      }

      while i < count && chars[i].isWhitespace { i += 1 }
      var value = ""
      if i < count && chars[i] == "=" {
        i += 1
        while i < count && chars[i].isWhitespace { i += 1 }
        if i < count && (chars[i] == "\"" || chars[i] == "'") {
          let quote = chars[i]
          i += 1
          let valStart = i
          while i < count && chars[i] != quote { i += 1 }
          value = decodeEntities(String(chars[valStart..<i]))
          if i < count { i += 1 }
        } else {
          let valStart = i
          while i < count && !chars[i].isWhitespace { i += 1 }
          value = decodeEntities(String(chars[valStart..<i]))
        }
      }
      attrs[attrName] = value
    }

    return (attrs, selfClosing)
  }

  private static func buildDOM(from tokens: [Token]) -> DOMNode {
    let root = DOMNode(tag: nil)
    var stack: [DOMNode] = [root]
    let maxDepth = 40

    for token in tokens {
      switch token {
      case .text(let raw):
        let decoded = decodeEntities(raw)
        if !decoded.isEmpty {
          stack.last?.children.append(DOMNode(tag: nil, text: decoded))
        }
      case .open(let name, let attributes, let selfClosing):
        let node = DOMNode(tag: name, attributes: attributes)
        stack.last?.children.append(node)
        if !selfClosing && stack.count < maxDepth {
          // Implicitly close sibling list item or paragraph on block-level starts
          if name == "li", let top = stack.last, top.tag == "li" {
            stack.removeLast()
            stack.last?.children.removeLast()
            stack.last?.children.append(node)
          }
          stack.append(node)
        }
      case .close(let name):
        if let idx = stack.lastIndex(where: { $0.tag == name }), idx > 0 {
          stack.removeSubrange(idx...)
        }
      }
    }

    return root
  }

  private struct ArticleBuilder {
    var blocks: [ArticleBlock] = []
    var headings: [HeadingItem] = []
    private var nextId = 0

    mutating func makeId(_ prefix: String) -> String {
      nextId += 1
      return "\(prefix)-\(nextId)"
    }

    mutating func parseBlocks(_ nodes: [DOMNode], depth: Int) {
      guard depth < 32 else { return }
      var inlineBuffer: [DOMNode] = []

      func flushInlineParagraph() {
        let items = collapseInlines(parseInlines(inlineBuffer))
        inlineBuffer.removeAll(keepingCapacity: true)
        guard hasVisibleContent(items) else { return }
        blocks.append(.paragraph(id: makeId("p"), inlines: items, translation: nil))
      }

      var index = 0
      while index < nodes.count {
        let node = nodes[index]
        guard let tag = node.tag else {
          inlineBuffer.append(node)
          index += 1
          continue
        }

        if node.isTranslationSpan {
          let translated = normalizeWhitespace(node.rawText).trimmingCharacters(
            in: .whitespacesAndNewlines)
          let language = node.attributes["lang"] ?? ""
          if !translated.isEmpty {
            if hasVisibleContent(collapseInlines(parseInlines(inlineBuffer))) {
              let items = collapseInlines(parseInlines(inlineBuffer))
              inlineBuffer.removeAll(keepingCapacity: true)
              blocks.append(.paragraph(id: makeId("p"), inlines: items, translation: translated))
            } else if let last = blocks.popLast() {
              switch last {
              case .paragraph(let id, let inlines, nil):
                blocks.append(.paragraph(id: id, inlines: inlines, translation: translated))
              case .heading(let id, let level, let inlines, nil):
                blocks.append(
                  .heading(id: id, level: level, inlines: inlines, translation: translated))
              default:
                blocks.append(last)
                blocks.append(.translation(id: makeId("tr"), text: translated, language: language))
              }
            } else {
              blocks.append(.translation(id: makeId("tr"), text: translated, language: language))
            }
          }
          index += 1
          continue
        }

        switch tag {
        case "h1", "h2", "h3", "h4", "h5", "h6":
          flushInlineParagraph()
          let level = Int(tag.dropFirst()) ?? 2
          let (inlines, inlineTranslation) = extractInlinesAndTranslation(node.children)
          let clean = collapseInlines(inlines)
          if hasVisibleContent(clean) {
            let id = makeId("h")
            let title = clean.map(\.plainText).joined().trimmingCharacters(
              in: .whitespacesAndNewlines)
            headings.append(HeadingItem(id: id, level: level, title: title))
            blocks.append(
              .heading(id: id, level: level, inlines: clean, translation: inlineTranslation))
          }

        case "p":
          flushInlineParagraph()
          emitParagraphWithSplitImages(node.children, depth: depth + 1)

        case "img":
          flushInlineParagraph()
          if let src = node.attributes["src"]?.trimmingCharacters(in: .whitespacesAndNewlines),
            !src.isEmpty
          {
            blocks.append(
              .image(
                id: makeId("img"),
                url: src,
                alt: node.attributes["alt"] ?? "",
                caption: nil))
          }

        case "figure":
          flushInlineParagraph()
          emitFigure(node, depth: depth + 1)

        case "pre":
          flushInlineParagraph()
          let (language, code) = extractCodeBlock(node)
          if !code.isEmpty {
            blocks.append(.codeBlock(id: makeId("code"), language: language, code: code))
          }

        case "blockquote":
          flushInlineParagraph()
          var inner = ArticleBuilder(nextId: nextId)
          inner.parseBlocks(node.children, depth: depth + 1)
          nextId = inner.nextId
          if !inner.blocks.isEmpty {
            blocks.append(.blockquote(id: makeId("bq"), blocks: inner.blocks))
          }

        case "ul", "ol":
          flushInlineParagraph()
          let ordered = tag == "ol"
          var listItems: [ListItemBlock] = []
          for child in node.children where child.tag == "li" {
            var itemBuilder = ArticleBuilder(nextId: nextId)
            itemBuilder.parseBlocks(child.children, depth: depth + 1)
            nextId = itemBuilder.nextId
            if !itemBuilder.blocks.isEmpty {
              listItems.append(ListItemBlock(id: makeId("li"), blocks: itemBuilder.blocks))
            }
          }
          if !listItems.isEmpty {
            blocks.append(.list(id: makeId("list"), ordered: ordered, items: listItems))
          }

        case "dl":
          flushInlineParagraph()
          for child in node.children {
            if child.tag == "dt" {
              let items = collapseInlines(parseInlines(child.children))
              if hasVisibleContent(items) {
                blocks.append(
                  .paragraph(id: makeId("dt"), inlines: [.strong(items)], translation: nil))
              }
            } else if child.tag == "dd" {
              var inner = ArticleBuilder(nextId: nextId)
              inner.parseBlocks(child.children, depth: depth + 1)
              nextId = inner.nextId
              if !inner.blocks.isEmpty {
                blocks.append(.blockquote(id: makeId("dd"), blocks: inner.blocks))
              }
            }
          }

        case "table":
          flushInlineParagraph()
          emitTable(node)

        case "hr":
          flushInlineParagraph()
          blocks.append(.divider(id: makeId("hr")))

        case "details":
          flushInlineParagraph()
          var inner = ArticleBuilder(nextId: nextId)
          inner.parseBlocks(node.children, depth: depth + 1)
          nextId = inner.nextId
          if !inner.blocks.isEmpty {
            blocks.append(.blockquote(id: makeId("details"), blocks: inner.blocks))
          }

        case "summary":
          flushInlineParagraph()
          let items = collapseInlines(parseInlines(node.children))
          if hasVisibleContent(items) {
            blocks.append(
              .paragraph(id: makeId("sum"), inlines: [.strong(items)], translation: nil))
          }

        case "div", "section", "article", "main", "header", "footer", "aside", "nav", "address",
          "center", "body", "html":
          flushInlineParagraph()
          parseBlocks(node.children, depth: depth + 1)

        case "figcaption":
          flushInlineParagraph()
          let items = collapseInlines(parseInlines(node.children))
          if hasVisibleContent(items) {
            blocks.append(
              .paragraph(id: makeId("cap"), inlines: [.emphasis(items)], translation: nil))
          }

        default:
          inlineBuffer.append(node)
        }

        index += 1
      }

      flushInlineParagraph()
    }

    init(nextId: Int = 0) {
      self.nextId = nextId
    }

    private mutating func emitParagraphWithSplitImages(_ nodes: [DOMNode], depth: Int) {
      var inlineBuffer: [DOMNode] = []
      var lastParagraphIndex: Int?

      func flush() {
        let items = collapseInlines(parseInlines(inlineBuffer))
        inlineBuffer.removeAll(keepingCapacity: true)
        guard hasVisibleContent(items) else { return }
        blocks.append(.paragraph(id: makeId("p"), inlines: items, translation: nil))
        lastParagraphIndex = blocks.count - 1
      }

      func walk(_ list: [DOMNode]) {
        for node in list {
          if node.isTranslationSpan {
            let translated = normalizeWhitespace(node.rawText).trimmingCharacters(
              in: .whitespacesAndNewlines)
            guard !translated.isEmpty else { continue }
            flush()
            if let idx = lastParagraphIndex, case .paragraph(let id, let inlines, nil) = blocks[idx]
            {
              blocks[idx] = .paragraph(id: id, inlines: inlines, translation: translated)
            } else {
              blocks.append(
                .translation(
                  id: makeId("tr"), text: translated, language: node.attributes["lang"] ?? ""))
            }
          } else if node.tag == "img" {
            flush()
            if let src = node.attributes["src"]?.trimmingCharacters(in: .whitespacesAndNewlines),
              !src.isEmpty
            {
              blocks.append(
                .image(
                  id: makeId("img"),
                  url: src,
                  alt: node.attributes["alt"] ?? "",
                  caption: nil))
            }
          } else if node.tag == "a", containsImage(node) {
            // Unwrap linked image so the image renders at block width
            let linkURL = node.attributes["href"]
            var hasNonImage = false
            for child in node.children {
              if child.tag != "img"
                && !normalizeWhitespace(child.rawText).trimmingCharacters(
                  in: .whitespacesAndNewlines
                ).isEmpty
              {
                hasNonImage = true
                break
              }
            }
            if hasNonImage, let linkURL, !linkURL.isEmpty {
              inlineBuffer.append(node)
            } else {
              walk(node.children)
            }
          } else if node.tag == "figure" {
            flush()
            emitFigure(node, depth: depth + 1)
          } else {
            inlineBuffer.append(node)
          }
        }
      }

      walk(nodes)
      flush()
    }

    private func containsImage(_ node: DOMNode) -> Bool {
      if node.tag == "img" { return true }
      return node.children.contains(where: containsImage)
    }

    private mutating func emitFigure(_ node: DOMNode, depth: Int) {
      var images: [(url: String, alt: String)] = []
      var captionParts: [String] = []
      var otherNodes: [DOMNode] = []

      func collect(_ child: DOMNode) {
        if child.tag == "img" {
          if let src = child.attributes["src"]?.trimmingCharacters(in: .whitespacesAndNewlines),
            !src.isEmpty
          {
            images.append((src, child.attributes["alt"] ?? ""))
          }
        } else if child.tag == "figcaption" {
          let text = normalizeWhitespace(child.originalText).trimmingCharacters(
            in: .whitespacesAndNewlines)
          if !text.isEmpty { captionParts.append(text) }
          for sub in child.children where sub.isTranslationSpan {
            let tr = normalizeWhitespace(sub.rawText).trimmingCharacters(
              in: .whitespacesAndNewlines)
            if !tr.isEmpty { captionParts.append(tr) }
          }
        } else if child.tag == "a" || child.tag == "picture" || child.tag == "div"
          || child.tag == "span"
        {
          if containsImage(child) {
            for grand in child.children { collect(grand) }
          } else {
            otherNodes.append(child)
          }
        } else {
          otherNodes.append(child)
        }
      }

      for child in node.children { collect(child) }
      let caption = captionParts.isEmpty ? nil : captionParts.joined(separator: "\n")

      if !images.isEmpty {
        for (i, image) in images.enumerated() {
          blocks.append(
            .image(
              id: makeId("img"),
              url: image.url,
              alt: image.alt,
              caption: i == images.count - 1 ? caption : nil))
        }
      }
      if !otherNodes.isEmpty {
        parseBlocks(otherNodes, depth: depth + 1)
      }
    }

    private func extractCodeBlock(_ node: DOMNode) -> (language: String?, code: String) {
      var language: String?
      if let codeChild = node.children.first(where: { $0.tag == "code" }),
        let cls = codeChild.attributes["class"]
      {
        language = extractLanguage(from: cls)
      } else if let cls = node.attributes["class"] {
        language = extractLanguage(from: cls)
      }
      var code = node.preformattedText
      if code.hasPrefix("\n") { code.removeFirst() }
      while code.hasSuffix("\n") { code.removeLast() }
      return (language, code)
    }

    private func extractLanguage(from className: String) -> String? {
      for part in className.split(whereSeparator: \.isWhitespace) {
        let token = String(part)
        if token.hasPrefix("language-") {
          return String(token.dropFirst("language-".count))
        }
        if token.hasPrefix("lang-") {
          return String(token.dropFirst("lang-".count))
        }
      }
      return nil
    }

    private mutating func emitTable(_ tableNode: DOMNode) {
      var headers: [[InlineNode]] = []
      var rows: [[[InlineNode]]] = []

      func collectRows(_ nodes: [DOMNode], isHeaderSection: Bool) {
        for child in nodes {
          switch child.tag {
          case "thead":
            collectRows(child.children, isHeaderSection: true)
          case "tbody", "tfoot":
            collectRows(child.children, isHeaderSection: false)
          case "tr":
            let cells = child.children.filter { $0.tag == "th" || $0.tag == "td" }
            guard !cells.isEmpty else { continue }
            let allTH = cells.allSatisfy { $0.tag == "th" }
            let parsedCells = cells.map { collapseInlines(parseInlines($0.children)) }
            if headers.isEmpty && (isHeaderSection || allTH) {
              headers = parsedCells
            } else {
              rows.append(parsedCells)
            }
          default:
            continue
          }
        }
      }

      collectRows(tableNode.children, isHeaderSection: false)
      guard !headers.isEmpty || !rows.isEmpty else { return }
      blocks.append(.table(id: makeId("tbl"), headers: headers, rows: rows))
    }

    private func extractInlinesAndTranslation(_ nodes: [DOMNode]) -> ([InlineNode], String?) {
      var regular: [DOMNode] = []
      var translations: [String] = []
      for node in nodes {
        if node.isTranslationSpan {
          let text = normalizeWhitespace(node.rawText).trimmingCharacters(
            in: .whitespacesAndNewlines)
          if !text.isEmpty { translations.append(text) }
        } else {
          regular.append(node)
        }
      }
      let translation = translations.isEmpty ? nil : translations.joined(separator: " ")
      return (parseInlines(regular), translation)
    }

    private func parseInlines(_ nodes: [DOMNode]) -> [InlineNode] {
      var output: [InlineNode] = []
      for node in nodes {
        guard let tag = node.tag else {
          if let text = node.text {
            output.append(.text(normalizeWhitespace(text)))
          }
          continue
        }
        if node.isTranslationSpan {
          continue
        }
        switch tag {
        case "br":
          output.append(.lineBreak)
        case "strong", "b":
          let children = parseInlines(node.children)
          if !children.isEmpty { output.append(.strong(children)) }
        case "em", "i", "cite":
          let children = parseInlines(node.children)
          if !children.isEmpty { output.append(.emphasis(children)) }
        case "del", "s", "strike":
          let children = parseInlines(node.children)
          if !children.isEmpty { output.append(.strikethrough(children)) }
        case "u", "ins":
          let children = parseInlines(node.children)
          if !children.isEmpty { output.append(.underline(children)) }
        case "code", "kbd", "samp", "tt":
          let value = node.preformattedText
          if !value.isEmpty { output.append(.code(value)) }
        case "a":
          let children = parseInlines(node.children)
          if let href = node.attributes["href"]?.trimmingCharacters(in: .whitespacesAndNewlines),
            isSafeLink(href), !children.isEmpty
          {
            output.append(.link(url: href, children: children))
          } else {
            output.append(contentsOf: children)
          }
        case "img":
          if let alt = node.attributes["alt"]?.trimmingCharacters(in: .whitespacesAndNewlines),
            !alt.isEmpty
          {
            output.append(.text("[\(alt)]"))
          }
        case "p", "div":
          let children = parseInlines(node.children)
          if !children.isEmpty {
            if !output.isEmpty { output.append(.lineBreak) }
            output.append(contentsOf: children)
          }
        default:
          output.append(contentsOf: parseInlines(node.children))
        }
      }
      return output
    }

    private func isSafeLink(_ href: String) -> Bool {
      let lower = href.lowercased()
      return lower.hasPrefix("https://") || lower.hasPrefix("http://") || lower.hasPrefix("mailto:")
    }

    private func normalizeWhitespace(_ input: String) -> String {
      var result = ""
      result.reserveCapacity(input.count)
      var lastWasSpace = false
      for ch in input {
        if ch.isWhitespace && ch != "\u{00A0}" {
          if !lastWasSpace {
            result.append(" ")
            lastWasSpace = true
          }
        } else {
          result.append(ch)
          lastWasSpace = false
        }
      }
      return result
    }

    private func collapseInlines(_ nodes: [InlineNode]) -> [InlineNode] {
      var merged: [InlineNode] = []
      for node in nodes {
        if case .text(let newText) = node, case .text(let oldText)? = merged.last {
          if oldText.hasSuffix(" ") && newText.hasPrefix(" ") {
            merged[merged.count - 1] = .text(oldText + newText.dropFirst())
          } else {
            merged[merged.count - 1] = .text(oldText + newText)
          }
        } else {
          merged.append(node)
        }
      }
      // Trim leading/trailing spaces on boundary text nodes
      while case .text(let text)? = merged.first {
        let trimmed = String(text.drop(while: { $0 == " " }))
        if trimmed.isEmpty {
          merged.removeFirst()
        } else {
          merged[0] = .text(trimmed)
          break
        }
      }
      while case .text(let text)? = merged.last {
        var trimmed = text
        while trimmed.hasSuffix(" ") { trimmed.removeLast() }
        if trimmed.isEmpty {
          merged.removeLast()
        } else {
          merged[merged.count - 1] = .text(trimmed)
          break
        }
      }
      return merged
    }

    private func hasVisibleContent(_ nodes: [InlineNode]) -> Bool {
      for node in nodes {
        switch node {
        case .text(let value), .code(let value):
          if !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return true }
        case .lineBreak:
          continue
        case .strong(let children), .emphasis(let children), .strikethrough(let children),
          .underline(let children):
          if hasVisibleContent(children) { return true }
        case .link(_, let children):
          if hasVisibleContent(children) { return true }
        }
      }
      return false
    }
  }

  static func attributedString(
    from inlines: [InlineNode],
    fontSize: Double,
    fontDesign: Font.Design,
    baseColor: Color = .primary,
    linkColor: Color = .orange,
    baseBold: Bool = false,
    baseItalic: Bool = false
  ) -> AttributedString {
    var result = AttributedString()
    for node in inlines {
      switch node {
      case .text(let value):
        var chunk = AttributedString(value)
        chunk.foregroundColor = baseColor
        chunk.font = fontFor(size: fontSize, design: fontDesign, bold: baseBold, italic: baseItalic)
        result.append(chunk)

      case .strong(let children):
        result.append(
          attributedString(
            from: children,
            fontSize: fontSize,
            fontDesign: fontDesign,
            baseColor: baseColor,
            linkColor: linkColor,
            baseBold: true,
            baseItalic: baseItalic))

      case .emphasis(let children):
        result.append(
          attributedString(
            from: children,
            fontSize: fontSize,
            fontDesign: fontDesign,
            baseColor: baseColor,
            linkColor: linkColor,
            baseBold: baseBold,
            baseItalic: true))

      case .strikethrough(let children):
        var chunk = attributedString(
          from: children,
          fontSize: fontSize,
          fontDesign: fontDesign,
          baseColor: baseColor,
          linkColor: linkColor,
          baseBold: baseBold,
          baseItalic: baseItalic)
        chunk.strikethroughStyle = .single
        result.append(chunk)

      case .underline(let children):
        var chunk = attributedString(
          from: children,
          fontSize: fontSize,
          fontDesign: fontDesign,
          baseColor: baseColor,
          linkColor: linkColor,
          baseBold: baseBold,
          baseItalic: baseItalic)
        chunk.underlineStyle = .single
        result.append(chunk)

      case .code(let value):
        var chunk = AttributedString(value)
        chunk.font = .system(size: max(11, fontSize - 1), design: .monospaced)
        chunk.foregroundColor = baseColor
        chunk.backgroundColor = Color.primary.opacity(0.08)
        result.append(chunk)

      case .link(let urlString, let children):
        var chunk = attributedString(
          from: children,
          fontSize: fontSize,
          fontDesign: fontDesign,
          baseColor: linkColor,
          linkColor: linkColor,
          baseBold: baseBold,
          baseItalic: baseItalic)
        if let url = URL(string: urlString) {
          chunk.link = url
        }
        result.append(chunk)

      case .lineBreak:
        result.append(AttributedString("\n"))
      }
    }
    return result
  }

  private static func fontFor(
    size: Double,
    design: Font.Design,
    bold: Bool,
    italic: Bool
  ) -> Font {
    var font = Font.system(size: size, weight: bold ? .semibold : .regular, design: design)
    if italic { font = font.italic() }
    return font
  }
}

enum ArticleDateFormatter {
  static func parse(_ isoString: String?) -> Date? {
    guard let isoString, !isoString.isEmpty else { return nil }
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = fractional.date(from: isoString) { return date }
    let plain = ISO8601DateFormatter()
    plain.formatOptions = [.withInternetDateTime]
    return plain.date(from: isoString)
  }

  static func relative(_ isoString: String?, now: Date = Date()) -> String {
    guard let date = parse(isoString) else { return "" }
    let seconds = Int(now.timeIntervalSince(date))
    if seconds < 60 { return "刚刚" }
    let minutes = seconds / 60
    if minutes < 60 { return "\(minutes) 分钟前" }
    let hours = minutes / 60
    if hours < 24 { return "\(hours) 小时前" }
    let days = hours / 24
    if days < 7 { return "\(days) 天前" }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "zh_CN")
    formatter.dateFormat =
      Calendar.current.isDate(date, equalTo: now, toGranularity: .year)
      ? "MM-dd"
      : "yyyy-MM-dd"
    return formatter.string(from: date)
  }

  static func full(_ isoString: String?) -> String {
    guard let date = parse(isoString) else { return "" }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "zh_CN")
    formatter.dateFormat = "yyyy-MM-dd HH:mm"
    return formatter.string(from: date)
  }
}
