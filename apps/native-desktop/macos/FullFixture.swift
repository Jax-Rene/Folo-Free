import Foundation

private func check(_ condition: Bool, _ message: String) {
  if !condition {
    fputs("FAIL: \(message)\n", stderr)
    exit(1)
  }
}

@main
struct FullFixture {
  @MainActor private static func checkTranslationLoop() async throws {
    func page(_ translated: Int, next: Int?) -> AIResponse {
      AIResponse(
        text: "", cached: false, title: "Title", html: "<p>Translated \(translated)</p>",
        total: 30, translatedCount: translated, done: next == nil, nextStart: next)
    }

    // Blocks 6...8 and 15...19 are already cached. No UI scroll events are needed.
    var starts: [Int] = []
    var progress: [Int] = []
    try await Reader.translateArticle { start, count in
      check(count == 6, "Unexpected translation range size")
      starts.append(start)
      switch start {
      case 0: return page(14, next: 9)
      case 9: return page(20, next: 20)
      case 20: return page(26, next: 26)
      case 26: return page(30, next: nil)
      default: throw Failure.response
      }
    } onProgress: { response in
      progress.append(response.translatedCount ?? -1)
    }
    check(starts == [0, 9, 20, 26], "Expected exact server nextStart offsets")
    check(progress == [14, 20, 26, 30], "Expected all ranges through the last paragraph")

    var calls = 0
    do {
      try await Reader.translateArticle { start, count in
        calls += 1
        check(calls <= 2, "Repeated a stalled range")
        return page(6, next: start + count)
      } onProgress: { _ in
        check(calls == 1, "Published a stale response")
      }
      check(false, "Accepted a stalled translation")
    } catch Failure.response {}
    check(calls == 2, "Unexpected requests before detecting missing progress")

    let task = Task {
      try await Reader.translateArticle { _, _ in
        withUnsafeCurrentTask { $0?.cancel() }
        return page(6, next: 6)
      } onProgress: { _ in
        check(false, "Cancelled translation overwrote the current article")
      }
    }
    do {
      try await task.value
      check(false, "Expected translation cancellation")
    } catch is CancellationError {}
  }

  @MainActor static func main() async {
    do {
      try await checkTranslationLoop()
      let input = try JSONDecoder().decode(
        [String: String].self, from: FileHandle.standardInput.readDataToEndOfFile())
      let client = Reader(
        transport: Transport(Data(base64Encoded: input["cert"]!)!),
        service: "dev.jaxrene.folo.fullfixture." + input["scope"]!)
      let origin = input["origin"]!
      let password = input["password"]!

      // 1. Login & restore
      try await client.login(origin, password)
      check(try await client.restore(), "Restore failed")
      check(client.origin == origin, "Origin mismatch")

      // 2. Fetch state
      let state = try await client.fetchState()
      check(state.feeds.count == 1, "Expected 1 feed, got \(state.feeds.count)")
      let feedId = state.feeds[0].feedId
      check(state.counts[feedId] == 2, "Expected 2 unread entries")
      check(state.providers.count == 2, "Expected 2 AI providers")

      // 3. List & paginate
      let all = try await client.listEntries(EntryQuery(limit: 10))
      check(all.count == 2, "Expected 2 entries")
      let page1 = try await client.listEntries(EntryQuery(limit: 1))
      check(page1.count == 1, "Expected 1 entry on page 1")
      let page2 = try await client.listEntries(
        EntryQuery(publishedAfter: page1[0].entries.publishedAt, limit: 1))
      check(page2.count == 1 && page2[0].id != page1[0].id, "Pagination failed")

      // 4. Fetch full entry + HTML parse + authenticated image fetch
      let target = all[0]
      let full = try await client.fetchEntry(target.id)
      let content = full.entries.content ?? ""
      let parsed = HTMLDocument.parse(content)
      check(parsed.headings.count == 1, "Expected 1 heading in article")
      let imgURL = parsed.blocks.compactMap { block -> String? in
        if case .image(_, let url, _, _) = block { return url }
        return nil
      }.first
      check(imgURL != nil, "Expected image block in article")
      let pngBytes = try await client.fetchImageData(imgURL!)
      check(pngBytes.starts(with: [0x89, 0x50, 0x4E, 0x47]), "Invalid PNG header")

      // 5. Read / unread / star / unstar
      try await client.markRead([target.id])
      check(try await client.fetchEntry(target.id).read == true, "Expected read=true")
      try await client.markUnread(target.id)
      check(try await client.fetchEntry(target.id).read == false, "Expected read=false")

      try await client.setStarred(target.id, starred: true)
      let starred = try await client.listEntries(EntryQuery(isCollection: true, limit: 10))
      check(starred.count == 1 && starred[0].id == target.id, "Expected starred entry")
      try await client.setStarred(target.id, starred: false)
      check(
        try await client.listEntries(EntryQuery(isCollection: true, limit: 10)).isEmpty,
        "Expected no starred")

      // 6. AI preferences, provider switching, summary & bilingual translation
      let initialPrefs = try await client.fetchAIPreferences()
      check(initialPrefs.languages["zh-CN"] == "简体中文", "Missing zh-CN language")
      let updatedPrefs = try await client.updateAIPreferences(
        action: "summary", language: "en", provider: "gemini")
      check(updatedPrefs.preferences.summary == "en", "Summary pref did not update")
      check(updatedPrefs.provider == "gemini", "Provider pref did not update")

      let summary = try await client.runAI(
        entryId: target.id, action: "summary", language: "en", provider: "gemini")
      check(!summary.text.isEmpty && !summary.cached, "Expected fresh summary")
      let cachedSummary = try await client.runAI(
        entryId: target.id, action: "summary", language: "en", provider: "gemini")
      check(cachedSummary.cached && cachedSummary.text == summary.text, "Expected cached summary")

      let translation = try await client.runAI(
        entryId: target.id, action: "translation", language: "zh-CN", provider: "deepseek")
      check(translation.title != nil && translation.html != nil, "Expected bilingual response")
      let parsedTr = HTMLDocument.parse(translation.html!)
      let hasTranslated = parsedTr.blocks.contains { block in
        switch block {
        case .paragraph(_, _, let tr): return tr != nil
        case .heading(_, _, _, let tr): return tr != nil
        case .translation: return true
        default: return false
        }
      }
      check(hasTranslated, "Expected translated block in parsed bilingual HTML")

      // 7. Mark all read
      try await client.markAllRead(feedId: feedId)
      check(
        try await client.fetchState().counts[feedId] == 0, "Expected 0 unread after markAllRead")

      // 8. Subscription CRUD, category filter, refresh & OPML export/import
      try await client.updateSubscription(feedId: feedId, title: "Renamed Feed", category: "Tech")
      let afterUpdate = try await client.fetchState()
      check(
        afterUpdate.feeds[0].title == "Renamed Feed" && afterUpdate.feeds[0].category == "Tech",
        "Update failed")

      let catEntries = try await client.listEntries(EntryQuery(feedIdList: [feedId], limit: 10))
      check(catEntries.count == 2, "Expected 2 entries via feedIdList filter")

      let refreshed = try await client.refreshFeeds(feedId: feedId)
      check(
        refreshed.total == 1 && refreshed.failed.isEmpty, "Expected successful single-feed refresh")

      let opml = try await client.exportOPML()
      check(opml.contains("Renamed Feed") && opml.contains("Tech"), "OPML export missing feed")

      let importRes = try await client.importOPML(opml)
      check(importRes.conflictItems.count == 1, "Expected 1 conflict on re-import")

      try await client.deleteSubscription(feedId: feedId)
      check(try await client.fetchState().feeds.isEmpty, "Expected 0 feeds after delete")

      // 9. Logout
      try await client.logout()
      check(try await client.restore() == false, "Session should be cleared after logout")

      print("All FullFixture native E2E checks passed")
    } catch {
      fputs("FullFixture failed: \(error)\n", stderr)
      exit(1)
    }
  }
}
