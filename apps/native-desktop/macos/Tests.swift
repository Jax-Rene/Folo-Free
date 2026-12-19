import Foundation

private func check(_ condition: @autoclosure () -> Bool, _ message: String) {
  if !condition() {
    fputs("FAIL: \(message)\n", stderr)
    exit(1)
  }
}

@main
struct HTMLTests {
  static func main() {
    // 1. Entities
    check(
      HTMLDocument.decodeEntities(
        "Tom &amp; Jerry &lt;3&gt; &quot;hi&quot; &#65; &#x42; &mdash; &nbsp;end")
        == "Tom & Jerry <3> \"hi\" A B \u{2014} \u{00A0}end",
      "Entity decoding failed")

    // 2. Headings + TOC + inline styles + safe link filtering
    let richHTML = """
      <script>alert('xss')</script>
      <style>.x { color: red }</style>
      <h1>Main Title</h1>
      <p>Hello <strong>bold <em>italic</em></strong> and <a href="https://example.com">link</a> and <a href="javascript:alert(1)">bad</a> with <code>let x = 1</code>.</p>
      <h2>Section Two</h2>
      <p>Line 1<br/>Line 2</p>
      <hr>
      """
    let parsedRich = HTMLDocument.parse(richHTML)
    check(parsedRich.headings.count == 2, "Expected 2 headings, got \(parsedRich.headings.count)")
    check(
      parsedRich.headings[0].level == 1 && parsedRich.headings[0].title == "Main Title",
      "Heading 1 mismatch")
    check(
      parsedRich.headings[1].level == 2 && parsedRich.headings[1].title == "Section Two",
      "Heading 2 mismatch")

    let richJoined = parsedRich.blocks.compactMap { block -> String? in
      if case .paragraph(_, let inlines, _) = block { return inlines.map(\.plainText).joined() }
      return nil
    }.joined(separator: " | ")
    check(!richJoined.contains("alert"), "Script tag leaked into output")
    check(!richJoined.contains("color: red"), "Style tag leaked into output")
    check(richJoined.contains("bold italic"), "Nested inline formatting lost")
    check(richJoined.contains("let x = 1"), "Inline code lost")
    check(richJoined.contains("Line 1\nLine 2"), "Line break lost")

    // Verify javascript: link was stripped to plain text
    if case .paragraph(_, let inlines, _) = parsedRich.blocks[1] {
      let links = inlines.compactMap { node -> String? in
        if case .link(let url, _) = node { return url }
        return nil
      }
      check(links == ["https://example.com"], "Unexpected link list: \(links)")
    } else {
      check(false, "Expected paragraph at index 1")
    }

    // 3. Figures, captions, and inline split images
    let imageHTML = """
      <figure><img src="/media/abc" alt="Cover"/><figcaption>Photo caption</figcaption></figure>
      <p>Before <img src="https://img.example.com/1.png" alt="Mid"/> After</p>
      """
    let parsedImages = HTMLDocument.parse(imageHTML)
    check(parsedImages.blocks.count == 4, "Expected 4 blocks, got \(parsedImages.blocks.count)")
    if case .image(_, let url, let alt, let caption) = parsedImages.blocks[0] {
      check(url == "/media/abc" && alt == "Cover" && caption == "Photo caption", "Figure mismatch")
    } else {
      check(false, "Expected figure image block")
    }
    if case .paragraph(_, let inlines, _) = parsedImages.blocks[1] {
      check(inlines.map(\.plainText).joined() == "Before", "Expected Before paragraph")
    } else {
      check(false, "Expected Before paragraph")
    }
    if case .image(_, let url, let alt, _) = parsedImages.blocks[2] {
      check(url == "https://img.example.com/1.png" && alt == "Mid", "Split image mismatch")
    } else {
      check(false, "Expected split image block")
    }
    if case .paragraph(_, let inlines, _) = parsedImages.blocks[3] {
      check(inlines.map(\.plainText).joined() == "After", "Expected After paragraph")
    } else {
      check(false, "Expected After paragraph")
    }

    // 4. Code block preserving whitespace
    let codeHTML =
      "<pre><code class=\"language-swift\">\nfunc greet() {\n  print(\"hi\")\n}\n</code></pre>"
    let parsedCode = HTMLDocument.parse(codeHTML)
    check(parsedCode.blocks.count == 1, "Expected 1 code block")
    if case .codeBlock(_, let lang, let code) = parsedCode.blocks[0] {
      check(lang == "swift", "Expected swift language")
      check(code == "func greet() {\n  print(\"hi\")\n}", "Code whitespace not preserved: \(code)")
    } else {
      check(false, "Expected codeBlock")
    }

    // 5. Blockquote + nested list + table
    let complexHTML = """
      <blockquote><p>Quoted text</p></blockquote>
      <ul><li>One<ul><li>Nested</li></ul></li><li>Two</li></ul>
      <table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>A</td><td>1</td></tr></tbody></table>
      """
    let parsedComplex = HTMLDocument.parse(complexHTML)
    check(
      parsedComplex.blocks.count == 3,
      "Expected 3 complex blocks, got \(parsedComplex.blocks.count)")
    if case .blockquote(_, let children) = parsedComplex.blocks[0] {
      check(children.count == 1, "Expected 1 blockquote child")
    } else {
      check(false, "Expected blockquote")
    }
    if case .list(_, let ordered, let items) = parsedComplex.blocks[1] {
      check(!ordered && items.count == 2, "Expected unordered list of 2 items")
    } else {
      check(false, "Expected list")
    }
    if case .table(_, let headers, let rows) = parsedComplex.blocks[2] {
      check(headers.count == 2 && rows.count == 1 && rows[0].count == 2, "Table structure mismatch")
    } else {
      check(false, "Expected table")
    }

    // 6. Bilingual spans (exact output format from selfhost/bilingual.ts)
    let bilingualHTML = """
      <p>Hello world.<span lang="zh-CN" dir="auto">你好，世界。</span></p>
      <span lang="zh-CN" dir="auto">独立译文段落。</span>
      """
    let parsedBilingual = HTMLDocument.parse(bilingualHTML)
    check(
      parsedBilingual.blocks.count == 2,
      "Expected 2 bilingual blocks, got \(parsedBilingual.blocks.count)")
    if case .paragraph(_, let inlines, let tr) = parsedBilingual.blocks[0] {
      check(inlines.map(\.plainText).joined() == "Hello world.", "Original text wrong")
      check(tr == "你好，世界。", "Inline translation wrong: \(String(describing: tr))")
    } else {
      check(false, "Expected paragraph with translation")
    }
    if case .translation(_, let text, let lang) = parsedBilingual.blocks[1] {
      check(text == "独立译文段落。" && lang == "zh-CN", "Standalone translation wrong")
    } else {
      check(false, "Expected standalone translation")
    }

    // 7. Malformed HTML does not crash
    let malformed = "<div><p>Unclosed <b>bold <i>italic </p></div></b><img src=\"x\"><broken"
    let parsedMalformed = HTMLDocument.parse(malformed)
    check(!parsedMalformed.blocks.isEmpty, "Malformed HTML produced no blocks")

    // 8. Date formatter
    let now = ISO8601DateFormatter().date(from: "2026-12-19T12:00:00Z")!
    check(
      ArticleDateFormatter.relative("2026-12-19T11:59:30.000Z", now: now) == "刚刚",
      "Relative just now failed")
    check(
      ArticleDateFormatter.relative("2026-12-19T11:45:00Z", now: now) == "15 分钟前",
      "Relative minutes failed")
    check(
      ArticleDateFormatter.relative("2026-12-19T09:00:00Z", now: now) == "3 小时前",
      "Relative hours failed")
    check(
      ArticleDateFormatter.relative("2026-12-17T12:00:00Z", now: now) == "2 天前",
      "Relative days failed")
    check(!ArticleDateFormatter.full("2026-12-19T12:00:00Z").isEmpty, "Full date failed")

    print("All HTMLDocument & ArticleDateFormatter tests passed")
  }
}
