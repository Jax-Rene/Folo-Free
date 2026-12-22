import AppKit
import Combine
import Foundation

enum SidebarSelection: Hashable {
  case all
  case unread
  case starred
  case category(String)
  case feed(String)
}

struct CategoryGroup: Identifiable, Equatable {
  let name: String
  let feeds: [FeedSummary]
  var id: String { name }
}

@MainActor
final class AppStore: ObservableObject {
  let client: Reader
  let imageCache: AuthenticatedImageCache
  let settings: ReaderSettings
  weak var updates: DesktopUpdates?

  @Published var addressInput = ""
  @Published private(set) var origin = ""
  @Published private(set) var signedIn = false
  @Published private(set) var isRestoring = true
  @Published private(set) var isAuthenticating = false
  @Published var errorMessage = ""
  @Published var bannerMessage = ""

  @Published private(set) var feeds: [FeedSummary] = []
  @Published private(set) var unreadCounts: [String: Int] = [:]
  @Published var selection: SidebarSelection? = .all

  @Published private(set) var entries: [Row] = []
  @Published var selectedEntryId: String?
  @Published private(set) var loadedEntry: Row?
  @Published private(set) var isLoadingEntries = false
  @Published private(set) var isLoadingMore = false
  @Published private(set) var isLoadingArticle = false
  @Published private(set) var hasMoreEntries = false
  @Published private(set) var isRefreshing = false
  @Published var searchText = ""

  @Published private(set) var aiPrefs: AIPreferences?
  @Published private(set) var aiProviders: [AIProviderInfo] = []
  @Published private(set) var selectedProvider = ""
  @Published private(set) var summaryLanguage = "zh-CN"
  @Published private(set) var translationLanguage = "zh-CN"
  @Published private(set) var summaries: [String: AIResponse] = [:]
  @Published private(set) var translations: [String: AIResponse] = [:]
  @Published private(set) var translationProgress: [String: (translated: Int, total: Int, done: Bool)] = [:]
  @Published private(set) var visibleSummaries: Set<String> = []
  @Published private(set) var visibleTranslations: Set<String> = []
  @Published private(set) var aiRunningAction: String?
  @Published var aiError = ""

  @Published var showingAddSubscription = false
  @Published var editingFeed: FeedSummary?
  @Published var lightboxImage: LightboxImageItem?

  private var listTask: Task<Void, Never>?
  private var entryTask: Task<Void, Never>?
  private var aiTask: Task<Void, Never>?
  private var translationTasks: [String: [Task<Void, Never>]] = [:]
  private var inFlightChunks: [String: Set<Int>] = [:]
  private var completedChunks: [String: Set<Int>] = [:]
  private var bannerTask: Task<Void, Never>?

  private let translationChunkSize = 6
  private let pageSize = 50
  private let lastOriginKey = "reader.lastOrigin"

  init(
    settings: ReaderSettings,
    service: String = "io.github.folo-free.reader",
    transport: Transport? = nil
  ) {
    self.settings = settings
    #if FIXTURE
      let resolvedTransport = transport!
    #else
      let resolvedTransport = transport ?? Transport()
    #endif
    let reader = Reader(transport: resolvedTransport, service: service)
    self.client = reader
    self.imageCache = AuthenticatedImageCache(reader: reader)
    self.addressInput = UserDefaults.standard.string(forKey: lastOriginKey) ?? ""
  }

  // MARK: - Computed Properties

  var totalUnread: Int {
    unreadCounts.values.reduce(0, +)
  }

  func unreadCount(for feedId: String) -> Int {
    unreadCounts[feedId] ?? 0
  }

  func unreadCount(for group: CategoryGroup) -> Int {
    group.feeds.reduce(0) { $0 + unreadCount(for: $1.feedId) }
  }

  var existingCategories: [String] {
    Array(Set(feeds.map(\.category).filter { !$0.isEmpty })).sorted()
  }

  var categoryGroups: [CategoryGroup] {
    let grouped = Dictionary(grouping: feeds.filter { !$0.category.isEmpty }, by: \.category)
    return grouped.keys.sorted().map { name in
      CategoryGroup(
        name: name,
        feeds: (grouped[name] ?? []).sorted {
          $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending
        })
    }
  }

  var uncategorizedFeeds: [FeedSummary] {
    feeds.filter { $0.category.isEmpty }
      .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
  }

  var selectionTitle: String {
    switch selection ?? .all {
    case .all: return "全部文章"
    case .unread: return "未读"
    case .starred: return "收藏"
    case .category(let name): return name
    case .feed(let feedId):
      return feeds.first(where: { $0.feedId == feedId })?.title ?? "订阅源"
    }
  }

  var displayedEntries: [Row] {
    let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !query.isEmpty else { return entries }
    return entries.filter { row in
      row.entries.title.lowercased().contains(query)
        || (row.entries.description?.lowercased().contains(query) ?? false)
        || row.feeds.title.lowercased().contains(query)
        || (row.entries.author?.lowercased().contains(query) ?? false)
    }
  }

  var currentRow: Row? {
    if let loaded = loadedEntry, loaded.id == selectedEntryId {
      return loaded
    }
    return entries.first(where: { $0.id == selectedEntryId })
  }

  var availableLanguages: [(code: String, label: String)] {
    guard let map = aiPrefs?.languages, !map.isEmpty else {
      return [
        ("zh-CN", "简体中文"),
        ("zh-TW", "繁體中文"),
        ("en", "English"),
        ("ja", "日本語"),
        ("ko", "한국어"),
        ("fr", "Français"),
      ]
    }
    let priority = ["zh-CN", "zh-TW", "en", "ja", "ko", "fr", "de", "es"]
    return map.map { (code: $0.key, label: $0.value) }.sorted { lhs, rhs in
      let lIdx = priority.firstIndex(of: lhs.code) ?? Int.max
      let rIdx = priority.firstIndex(of: rhs.code) ?? Int.max
      if lIdx != rIdx { return lIdx < rIdx }
      return lhs.code < rhs.code
    }
  }

  func languageLabel(_ code: String) -> String {
    aiPrefs?.languages[code] ?? availableLanguages.first(where: { $0.code == code })?.label ?? code
  }

  var activeProviderLabel: String {
    aiProviders.first(where: { $0.id == selectedProvider })?.label
      ?? (selectedProvider.isEmpty ? "AI" : selectedProvider)
  }

  func summaryKey(entryId: String) -> String {
    "\(entryId)|\(summaryLanguage)|\(selectedProvider)"
  }

  func translationKey(entryId: String) -> String {
    "\(entryId)|\(translationLanguage)|\(selectedProvider)"
  }

  var currentSummary: AIResponse? {
    guard let id = selectedEntryId, visibleSummaries.contains(id) else { return nil }
    return summaries[summaryKey(entryId: id)]
  }

  var currentTranslation: AIResponse? {
    guard let id = selectedEntryId, visibleTranslations.contains(id) else { return nil }
    return translations[translationKey(entryId: id)]
  }

  // MARK: - Auth

  func restore() async {
    isRestoring = true
    defer { isRestoring = false }
    do {
      if try await client.restore() {
        origin = client.origin
        addressInput = client.origin
        signedIn = true
        await loadInitialData()
        updates?.resume()
      }
    } catch Failure.unauthorized {
      resetSession(message: "会话已过期，请重新登录")
    } catch Failure.storage {
      errorMessage = "无法读取钥匙串，请检查系统权限"
    } catch {
      errorMessage = "无法连接服务器，请检查网络或地址"
    }
  }

  func login(address: String, password: String) async {
    guard !isAuthenticating else { return }
    isAuthenticating = true
    errorMessage = ""
    defer { isAuthenticating = false }
    do {
      try await client.login(address, password)
      origin = client.origin
      addressInput = client.origin
      UserDefaults.standard.set(client.origin, forKey: lastOriginKey)
      signedIn = true
      await loadInitialData()
      updates?.resume()
    } catch {
      handleError(error, defaultMessage: "登录失败，请检查地址与密码")
    }
  }

  func logout() async {
    do {
      try await client.logout()
    } catch {
      // Session is already cleared locally
    }
    resetSession(message: "")
  }

  private func resetSession(message: String) {
    updates?.cancel()
    listTask?.cancel()
    entryTask?.cancel()
    aiTask?.cancel()
    cancelAllTranslationTasks()
    imageCache.clear()
    signedIn = false
    origin = ""
    feeds = []
    unreadCounts = [:]
    entries = []
    selectedEntryId = nil
    loadedEntry = nil
    hasMoreEntries = false
    summaries = [:]
    translations = [:]
    translationProgress = [:]
    inFlightChunks = [:]
    completedChunks = [:]
    visibleSummaries = []
    visibleTranslations = []
    aiPrefs = nil
    aiProviders = []
    aiError = ""
    aiRunningAction = nil
    errorMessage = message
    bannerMessage = ""
  }

  // MARK: - Data Loading

  private func loadInitialData() async {
    await refreshState()
    await loadAIPreferences()
    loadEntries(reset: true)
  }

  func refreshState() async {
    do {
      let state = try await client.fetchState()
      feeds = state.feeds
      unreadCounts = state.counts
      if aiProviders.isEmpty {
        aiProviders = state.providers
      }
      if selectedProvider.isEmpty {
        selectedProvider = state.provider
      }
    } catch {
      handleError(error, defaultMessage: "无法读取订阅状态")
    }
  }

  func refreshRemoteFeeds(feedId: String? = nil) async {
    guard !isRefreshing else { return }
    isRefreshing = true
    defer { isRefreshing = false }
    do {
      let result = try await client.refreshFeeds(feedId: feedId)
      await refreshState()
      loadEntries(reset: true)
      if result.failed.isEmpty {
        showBanner(feedId == nil ? "已刷新 \(result.total) 个订阅源" : "订阅源已刷新")
      } else {
        showBanner("刷新完成，\(result.failed.count) 个源失败")
      }
    } catch {
      handleError(error, defaultMessage: "刷新订阅源失败")
    }
  }

  func buildQuery(after cursor: String? = nil) -> EntryQuery {
    var query = EntryQuery(limit: pageSize)
    query.publishedAfter = cursor
    switch selection ?? .all {
    case .all:
      if settings.showUnreadOnly { query.read = false }
    case .unread:
      query.read = false
    case .starred:
      query.isCollection = true
    case .category(let name):
      query.feedIdList = feeds.filter { $0.category == name }.map(\.feedId)
      if settings.showUnreadOnly { query.read = false }
    case .feed(let feedId):
      query.feedId = feedId
      if settings.showUnreadOnly { query.read = false }
    }
    return query
  }

  func loadEntries(reset: Bool) {
    if reset {
      listTask?.cancel()
      isLoadingEntries = true
      isLoadingMore = false
    } else {
      guard !isLoadingMore && !isLoadingEntries && hasMoreEntries else { return }
      isLoadingMore = true
    }

    let cursor: String?
    if reset {
      cursor = nil
    } else if selection == .starred {
      cursor = entries.last?.collections?.createdAt
    } else {
      cursor = entries.last?.entries.publishedAt
    }

    let query = buildQuery(after: cursor)
    if case .category = selection, let list = query.feedIdList, list.isEmpty {
      entries = []
      hasMoreEntries = false
      isLoadingEntries = false
      isLoadingMore = false
      return
    }

    listTask = Task {
      defer {
        if reset {
          isLoadingEntries = false
        } else {
          isLoadingMore = false
        }
      }
      do {
        let fetched = try await client.listEntries(query)
        guard !Task.isCancelled else { return }
        if reset {
          entries = fetched
        } else {
          let existingIds = Set(entries.map(\.id))
          let unique = fetched.filter { !existingIds.contains($0.id) }
          entries.append(contentsOf: unique)
        }
        hasMoreEntries = fetched.count >= pageSize
        if let selected = selectedEntryId, let match = entries.first(where: { $0.id == selected }) {
          if loadedEntry?.id == selected {
            loadedEntry?.read = match.read
            loadedEntry?.collections = match.collections
          }
        }
      } catch {
        if !Task.isCancelled {
          handleError(error, defaultMessage: "文章列表加载失败")
        }
      }
    }
  }

  // MARK: - Selection & Reading

  func selectEntry(_ id: String?) {
    entryTask?.cancel()
    aiTask?.cancel()
    aiRunningAction = nil
    aiError = ""

    guard let id else {
      loadedEntry = nil
      isLoadingArticle = false
      return
    }

    if let preview = entries.first(where: { $0.id == id }) {
      loadedEntry = preview
    }
    isLoadingArticle = true

    entryTask = Task {
      defer { isLoadingArticle = false }
      do {
        let full = try await client.fetchEntry(id)
        guard !Task.isCancelled, selectedEntryId == id else { return }
        loadedEntry = full
        syncRowMetadata(full)

        if settings.autoMarkRead && !full.read {
          await setReadState(id, read: true)
        }
      } catch {
        if !Task.isCancelled {
          handleError(error, defaultMessage: "文章正文加载失败")
        }
      }
    }
  }

  private func syncRowMetadata(_ updated: Row) {
    if let idx = entries.firstIndex(where: { $0.id == updated.id }) {
      entries[idx].read = updated.read
      entries[idx].collections = updated.collections
    }
  }

  func selectNextEntry() {
    let list = displayedEntries
    guard !list.isEmpty else { return }
    guard let current = selectedEntryId, let idx = list.firstIndex(where: { $0.id == current })
    else {
      selectedEntryId = list[0].id
      return
    }
    if idx + 1 < list.count {
      selectedEntryId = list[idx + 1].id
    }
  }

  func selectPreviousEntry() {
    let list = displayedEntries
    guard !list.isEmpty else { return }
    guard let current = selectedEntryId, let idx = list.firstIndex(where: { $0.id == current })
    else {
      selectedEntryId = list[0].id
      return
    }
    if idx > 0 {
      selectedEntryId = list[idx - 1].id
    }
  }

  func toggleRead(_ id: String) {
    guard let row = (loadedEntry?.id == id ? loadedEntry : entries.first(where: { $0.id == id }))
    else {
      return
    }
    Task {
      await setReadState(id, read: !row.read)
    }
  }

  func setReadState(_ id: String, read: Bool) async {
    let row = (loadedEntry?.id == id ? loadedEntry : entries.first(where: { $0.id == id }))
    let feedId = row?.feeds.id
    let previouslyRead = row?.read ?? read
    guard previouslyRead != read else { return }

    // Optimistic update
    applyReadState(id, feedId: feedId, read: read)
    do {
      if read {
        try await client.markRead([id])
      } else {
        try await client.markUnread(id)
      }
    } catch {
      applyReadState(id, feedId: feedId, read: previouslyRead)
      handleError(error, defaultMessage: "更新已读状态失败")
    }
  }

  private func applyReadState(_ id: String, feedId: String?, read: Bool) {
    if let idx = entries.firstIndex(where: { $0.id == id }) {
      entries[idx].read = read
    }
    if loadedEntry?.id == id {
      loadedEntry?.read = read
    }
    if let feedId {
      let current = unreadCounts[feedId] ?? 0
      unreadCounts[feedId] = max(0, current + (read ? -1 : 1))
    }
  }

  func markAllRead(targetFeedId: String? = nil) async {
    var feedId: String? = targetFeedId
    var feedIdList: [String]?
    if feedId == nil {
      switch selection ?? .all {
      case .feed(let id):
        feedId = id
      case .category(let name):
        feedIdList = feeds.filter { $0.category == name }.map(\.feedId)
      case .starred:
        return
      case .all, .unread:
        break
      }
    }
    do {
      try await client.markAllRead(feedId: feedId, feedIdList: feedIdList)
      await refreshState()
      loadEntries(reset: true)
      showBanner("已全部标为已读")
    } catch {
      handleError(error, defaultMessage: "全部标为已读失败")
    }
  }

  func toggleStarred(_ id: String) {
    guard let row = (loadedEntry?.id == id ? loadedEntry : entries.first(where: { $0.id == id }))
    else {
      return
    }
    let nextStarred = !row.isStarred
    Task {
      await setStarred(id, starred: nextStarred)
    }
  }

  func setStarred(_ id: String, starred: Bool) async {
    let previous =
      (loadedEntry?.id == id
        ? loadedEntry?.collections : entries.first(where: { $0.id == id })?.collections)
    let mark =
      starred ? Row.CollectionMark(createdAt: ISO8601DateFormatter().string(from: Date())) : nil
    applyStarredState(id, mark: mark)
    do {
      try await client.setStarred(id, starred: starred)
      if selection == .starred && !starred {
        entries.removeAll { $0.id == id }
      }
      showBanner(starred ? "已收藏" : "已取消收藏")
    } catch {
      applyStarredState(id, mark: previous)
      handleError(error, defaultMessage: "更新收藏状态失败")
    }
  }

  private func applyStarredState(_ id: String, mark: Row.CollectionMark?) {
    if let idx = entries.firstIndex(where: { $0.id == id }) {
      entries[idx].collections = mark
    }
    if loadedEntry?.id == id {
      loadedEntry?.collections = mark
    }
  }

  // MARK: - AI Summary & Bilingual Translation

  func loadAIPreferences() async {
    do {
      let prefs = try await client.fetchAIPreferences()
      applyAIPreferences(prefs)
    } catch {
      // Non-fatal: AI may be unconfigured
    }
  }

  private func applyAIPreferences(_ prefs: AIPreferences) {
    aiPrefs = prefs
    aiProviders = prefs.providers
    if !prefs.provider.isEmpty { selectedProvider = prefs.provider }
    if !prefs.preferences.summary.isEmpty { summaryLanguage = prefs.preferences.summary }
    if !prefs.preferences.translation.isEmpty {
      translationLanguage = prefs.preferences.translation
    }
  }

  func changeAILanguage(action: String, language: String) async {
    if action == "summary" {
      summaryLanguage = language
      if let id = selectedEntryId { visibleSummaries.remove(id) }
    } else if action == "translation" {
      cancelAllTranslationTasks()
      translationLanguage = language
      if let id = selectedEntryId { visibleTranslations.remove(id) }
      inFlightChunks = [:]
      completedChunks = [:]
      translationProgress = [:]
    }
    do {
      let prefs = try await client.updateAIPreferences(action: action, language: language)
      applyAIPreferences(prefs)
    } catch {
      handleError(error, defaultMessage: "保存 AI 语言偏好失败")
    }
  }

  func changeAIProvider(_ provider: String) async {
    cancelAllTranslationTasks()
    selectedProvider = provider
    if let id = selectedEntryId {
      visibleSummaries.remove(id)
      visibleTranslations.remove(id)
    }
    inFlightChunks = [:]
    completedChunks = [:]
    translationProgress = [:]
    do {
      let prefs = try await client.updateAIPreferences(provider: provider)
      applyAIPreferences(prefs)
      showBanner("已切换 AI 提供商为 \(activeProviderLabel)")
    } catch {
      handleError(error, defaultMessage: "切换 AI 提供商失败")
    }
  }

  private func cancelAllTranslationTasks() {
    for tasks in translationTasks.values {
      for task in tasks { task.cancel() }
    }
    translationTasks = [:]
    inFlightChunks = [:]
    if aiRunningAction == "translation" {
      aiRunningAction = nil
    }
  }

  private func cancelTranslationTasks(for key: String) {
    if let tasks = translationTasks.removeValue(forKey: key) {
      for task in tasks { task.cancel() }
    }
    inFlightChunks[key] = []
    if aiRunningAction == "translation" && inFlightChunks.values.allSatisfy(\.isEmpty) {
      aiRunningAction = nil
    }
  }

  func toggleSummary() {
    guard let id = selectedEntryId else { return }
    aiError = ""
    if visibleSummaries.contains(id) {
      visibleSummaries.remove(id)
      return
    }
    let key = summaryKey(entryId: id)
    if summaries[key] != nil {
      visibleSummaries.insert(id)
      return
    }
    runAIAction(entryId: id, action: "summary", language: summaryLanguage, cacheKey: key)
  }

  func toggleTranslation() {
    guard let id = selectedEntryId else { return }
    aiError = ""
    let key = translationKey(entryId: id)
    if visibleTranslations.contains(id) {
      visibleTranslations.remove(id)
      cancelTranslationTasks(for: key)
      return
    }
    if translations[key] != nil {
      visibleTranslations.insert(id)
    }
    if let prog = translationProgress[key], prog.done {
      visibleTranslations.insert(id)
      return
    }
    requestTranslationChunk(entryId: id, cacheKey: key, start: 0, isPrefetch: false)
  }

  func ensureTranslationVisible(blockIndex: Int, totalBlocks: Int) {
    guard let id = selectedEntryId, visibleTranslations.contains(id) else { return }
    let key = translationKey(entryId: id)
    guard let prog = translationProgress[key], !prog.done, prog.total > 0, totalBlocks > 0 else {
      return
    }
    let ratio = Double(max(0, blockIndex)) / Double(max(1, totalBlocks))
    let targetIndex = min(prog.total - 1, Int(ratio * Double(prog.total)))
    let chunkStart = (targetIndex / translationChunkSize) * translationChunkSize
    requestTranslationChunk(entryId: id, cacheKey: key, start: chunkStart, isPrefetch: false)
    let prefetchStart = chunkStart + translationChunkSize
    if prefetchStart < prog.total {
      requestTranslationChunk(entryId: id, cacheKey: key, start: prefetchStart, isPrefetch: true)
    }
  }

  private func requestTranslationChunk(
    entryId: String,
    cacheKey: String,
    start: Int,
    isPrefetch: Bool
  ) {
    if completedChunks[cacheKey]?.contains(start) == true { return }
    if inFlightChunks[cacheKey]?.contains(start) == true { return }
    if let prog = translationProgress[cacheKey], prog.done { return }

    var activeSet = inFlightChunks[cacheKey] ?? []
    activeSet.insert(start)
    inFlightChunks[cacheKey] = activeSet
    if !isPrefetch {
      aiRunningAction = "translation"
      aiError = ""
    }

    let language = translationLanguage
    let provider = selectedProvider.isEmpty ? nil : selectedProvider
    let chunkSize = translationChunkSize

    let task = Task {
      defer {
        var set = inFlightChunks[cacheKey] ?? []
        set.remove(start)
        inFlightChunks[cacheKey] = set
        if inFlightChunks.values.allSatisfy(\.isEmpty) && aiRunningAction == "translation" {
          aiRunningAction = nil
        }
      }
      do {
        let response = try await client.runAI(
          entryId: entryId,
          action: "translation",
          language: language,
          provider: provider,
          start: start,
          count: chunkSize,
          includeTitle: true)
        guard !Task.isCancelled else { return }

        var doneSet = completedChunks[cacheKey] ?? []
        doneSet.insert(start)
        let total = response.total ?? 0
        let translatedCount = response.translatedCount ?? total
        let isDone = response.done ?? true
        if isDone && total > 0 {
          for idx in stride(from: 0, to: total, by: chunkSize) {
            doneSet.insert(idx)
          }
        }
        completedChunks[cacheKey] = doneSet
        translations[cacheKey] = response
        translationProgress[cacheKey] = (translated: translatedCount, total: total, done: isDone)
        if selectedEntryId == entryId {
          visibleTranslations.insert(entryId)
        }

        if !isPrefetch && !isDone && selectedEntryId == entryId && visibleTranslations.contains(entryId) {
          let nextSequential = start + chunkSize
          let prefetchTarget: Int? =
            nextSequential < total
            ? nextSequential
            : response.nextStart.map { ($0 / chunkSize) * chunkSize }
          if let prefetchTarget, prefetchTarget < total {
            requestTranslationChunk(
              entryId: entryId,
              cacheKey: cacheKey,
              start: prefetchTarget,
              isPrefetch: true)
          }
        }
      } catch Failure.unauthorized {
        resetSession(message: "会话已过期，请重新登录")
      } catch let Failure.server(message) {
        if !Task.isCancelled && (!isPrefetch || translations[cacheKey] == nil) {
          aiError = message
        }
      } catch {
        if !Task.isCancelled && (!isPrefetch || translations[cacheKey] == nil) {
          aiError = "AI 请求失败，请确认服务端已配置 API Key"
        }
      }
    }
    translationTasks[cacheKey, default: []].append(task)
  }

  private func runAIAction(entryId: String, action: String, language: String, cacheKey: String) {
    aiTask?.cancel()
    aiRunningAction = action
    aiError = ""
    let provider = selectedProvider.isEmpty ? nil : selectedProvider

    aiTask = Task {
      defer {
        if aiRunningAction == action {
          aiRunningAction = nil
        }
      }
      do {
        let response = try await client.runAI(
          entryId: entryId,
          action: action,
          language: language,
          provider: provider)
        guard !Task.isCancelled else { return }
        if action == "summary" {
          summaries[cacheKey] = response
          if selectedEntryId == entryId { visibleSummaries.insert(entryId) }
        } else {
          translations[cacheKey] = response
          if selectedEntryId == entryId { visibleTranslations.insert(entryId) }
        }
      } catch Failure.unauthorized {
        resetSession(message: "会话已过期，请重新登录")
      } catch let Failure.server(message) {
        if !Task.isCancelled { aiError = message }
      } catch {
        if !Task.isCancelled { aiError = "AI 请求失败，请确认服务端已配置 API Key" }
      }
    }
  }

  // MARK: - Subscriptions & OPML

  func addSubscription(url: String, title: String, category: String) async throws {
    try await client.subscribe(url: url, title: title, category: category)
    await refreshState()
    loadEntries(reset: true)
    showBanner("已添加订阅")
  }

  func updateSubscription(feedId: String, title: String, category: String) async throws {
    try await client.updateSubscription(feedId: feedId, title: title, category: category)
    await refreshState()
    loadEntries(reset: true)
    showBanner("订阅已更新")
  }

  func deleteSubscription(feedId: String) async {
    do {
      try await client.deleteSubscription(feedId: feedId)
      if selection == .feed(feedId) {
        selection = .all
      }
      await refreshState()
      loadEntries(reset: true)
      showBanner("已取消订阅")
    } catch {
      handleError(error, defaultMessage: "取消订阅失败")
    }
  }

  func importOPML(from url: URL) async {
    do {
      let granted = url.startAccessingSecurityScopedResource()
      defer { if granted { url.stopAccessingSecurityScopedResource() } }
      let xml = try String(contentsOf: url, encoding: .utf8)
      let result = try await client.importOPML(xml)
      await refreshState()
      loadEntries(reset: true)
      showBanner(
        "OPML 导入完成：成功 \(result.successfulItems.count)，已存在 \(result.conflictItems.count)，失败 \(result.parsedErrorItems.count)"
      )
    } catch {
      handleError(error, defaultMessage: "OPML 导入失败")
    }
  }

  func exportOPML(to url: URL) async {
    do {
      let xml = try await client.exportOPML()
      try xml.write(to: url, atomically: true, encoding: .utf8)
      showBanner("OPML 已导出")
    } catch {
      handleError(error, defaultMessage: "OPML 导出失败")
    }
  }

  // MARK: - Helpers

  func openCurrentInBrowser() {
    guard let raw = currentRow?.entries.url, let url = URL(string: raw),
      ["https", "http"].contains(url.scheme?.lowercased() ?? "")
    else { return }
    NSWorkspace.shared.open(url)
  }

  func copyCurrentLink() {
    guard let raw = currentRow?.entries.url, !raw.isEmpty else { return }
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(raw, forType: .string)
    showBanner("已复制文章链接")
  }

  func showBanner(_ message: String) {
    bannerTask?.cancel()
    bannerMessage = message
    bannerTask = Task {
      try? await Task.sleep(for: .seconds(3.5))
      if !Task.isCancelled && bannerMessage == message {
        bannerMessage = ""
      }
    }
  }

  private func handleError(_ error: Error, defaultMessage: String) {
    switch error {
    case Failure.address:
      errorMessage = "请输入合法的 HTTPS 服务根地址（不含路径）"
    case Failure.unauthorized:
      resetSession(message: "密码错误或会话已过期")
    case Failure.conflict:
      showBanner("该订阅已存在")
    case Failure.storage:
      errorMessage = "无法读写钥匙串，请检查系统权限"
    case Failure.server(let message):
      if signedIn { showBanner(message) } else { errorMessage = message }
    default:
      if signedIn { showBanner(defaultMessage) } else { errorMessage = defaultMessage }
    }
  }
}
