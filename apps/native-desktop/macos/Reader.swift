import Foundation
import Security

struct Row: Decodable, Identifiable, Equatable, Sendable {
  struct Entry: Decodable, Equatable, Sendable {
    let id: String
    let title: String
    let url: String?
    let description: String?
    let content: String?
    let publishedAt: String?
    let insertedAt: String?
    let author: String?
  }

  struct Feed: Decodable, Equatable, Sendable {
    let id: String?
    let title: String
    let url: String?
    let siteUrl: String?
    let image: String?
    let errorMessage: String?
  }

  struct CollectionMark: Decodable, Equatable, Sendable {
    let createdAt: String?
  }

  let entries: Entry
  let feeds: Feed
  var collections: CollectionMark?
  var read: Bool

  var id: String { entries.id }
  var isStarred: Bool { collections != nil }
}

struct FeedSummary: Decodable, Identifiable, Equatable, Sendable {
  let id: Int
  let url: String
  let title: String
  let site: String
  let category: String
  let checked: String?
  let error: String?
  let created: String

  var feedId: String { String(id) }
}

struct AIProviderInfo: Decodable, Identifiable, Equatable, Sendable {
  let id: String
  let label: String
  let model: String
  let configured: Bool
}

struct LocalState: Decodable, Equatable, Sendable {
  let feeds: [FeedSummary]
  let counts: [String: Int]
  let model: String
  let configured: Bool
  let provider: String
  let providers: [AIProviderInfo]
}

struct RefreshResult: Decodable, Equatable, Sendable {
  let total: Int
  let failed: [Int]
}

struct AILanguagePreferences: Decodable, Equatable, Sendable {
  let summary: String
  let translation: String
}

struct AIPreferences: Decodable, Equatable, Sendable {
  let languages: [String: String]
  let preferences: AILanguagePreferences
  let provider: String
  let providers: [AIProviderInfo]
}

struct AIResponse: Decodable, Equatable, Sendable {
  let text: String
  let cached: Bool
  let title: String?
  let html: String?
  let total: Int?
  let translatedCount: Int?
  let done: Bool?
  let nextStart: Int?
}

struct OPMLOutline: Decodable, Equatable, Sendable {
  let url: String
  let title: String
  let category: String
}

struct OPMLImportResult: Decodable, Equatable, Sendable {
  let successfulItems: [OPMLOutline]
  let conflictItems: [OPMLOutline]
  let parsedErrorItems: [OPMLOutline]
}

struct EntryQuery: Equatable, Sendable {
  var feedId: String?
  var feedIdList: [String]?
  var isCollection: Bool?
  var read: Bool?
  var publishedAfter: String?
  var limit: Int = 50

  func jsonObject() -> [String: Any] {
    var payload: [String: Any] = ["limit": limit]
    if let feedId { payload["feedId"] = feedId }
    if let feedIdList { payload["feedIdList"] = feedIdList }
    if let isCollection { payload["isCollection"] = isCollection }
    if let read { payload["read"] = read }
    if let publishedAfter { payload["publishedAfter"] = publishedAfter }
    return payload
  }
}

struct Envelope<T: Decodable>: Decodable { let data: T }

private struct ServerProblemBody: Decodable {
  let message: String?
}

enum Failure: Error, Equatable {
  case address
  case unauthorized
  case conflict
  case response
  case storage
  case server(String)
}

final class Transport: NSObject, URLSessionTaskDelegate, Sendable {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }

  #if FIXTURE
    let pin: Data
    init(_ pin: Data) { self.pin = pin }
    func urlSession(
      _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
      completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
      if challenge.protectionSpace.host == "127.0.0.1",
        let trust = challenge.protectionSpace.serverTrust,
        let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
        let leaf = chain.first, SecCertificateCopyData(leaf) as Data == pin
      {
        completionHandler(.useCredential, URLCredential(trust: trust))
      } else {
        completionHandler(.cancelAuthenticationChallenge, nil)
      }
    }
  #endif
}

@MainActor
final class Reader {
  private let http: URLSession
  private let externalHTTP: URLSession
  private let service: String
  private var cookie = ""
  private(set) var origin = ""

  #if !FIXTURE
    var updateSource: DesktopSource? {
      guard let address = URL(string: origin) else { return nil }
      return DesktopSource(address, cookie: cookie)
    }
  #endif

  init(transport: Transport, service: String) {
    self.service = service
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCredentialStorage = nil
    config.urlCache = nil
    config.timeoutIntervalForRequest = 20
    config.timeoutIntervalForResource = 90
    http = URLSession(configuration: config, delegate: transport, delegateQueue: nil)

    let externalConfig = URLSessionConfiguration.ephemeral
    externalConfig.httpCookieStorage = nil
    externalConfig.httpShouldSetCookies = false
    externalConfig.urlCredentialStorage = nil
    externalConfig.urlCache = nil
    externalConfig.timeoutIntervalForRequest = 20
    externalConfig.timeoutIntervalForResource = 40
    externalHTTP = URLSession(configuration: externalConfig)
  }

  private var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: "session",
    ]
  }

  func clear() throws {
    cookie = ""
    let status = SecItemDelete(query as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.storage }
  }

  private func configure(_ address: String) throws {
    let trimmed = address.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let parts = URLComponents(string: trimmed), parts.scheme == "https",
      let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
      parts.query == nil, parts.fragment == nil, ["", "/"].contains(parts.path),
      let url = parts.url, !trimmed.contains("\\")
    else { throw Failure.address }
    origin = String(url.absoluteString.dropLast(parts.path.count))
  }

  private func isSameOrigin(_ url: URL) -> Bool {
    guard let home = URL(string: origin),
      let homeScheme = home.scheme?.lowercased(),
      let homeHost = home.host?.lowercased(),
      let scheme = url.scheme?.lowercased(),
      let host = url.host?.lowercased()
    else { return false }
    let homePort = home.port ?? (homeScheme == "https" ? 443 : 80)
    let targetPort = url.port ?? (scheme == "https" ? 443 : 80)
    return scheme == homeScheme && host == homeHost && targetPort == homePort
      && url.user == nil && url.password == nil
  }

  func restore() async throws -> Bool {
    var options = query
    options[kSecReturnData as String] = true
    var result: CFTypeRef?
    let status = SecItemCopyMatching(options as CFDictionary, &result)
    if status == errSecItemNotFound { return false }
    guard status == errSecSuccess, let bytes = result as? Data,
      let pair = try? JSONDecoder().decode([String].self, from: bytes), pair.count == 2
    else { throw Failure.storage }
    try configure(pair[0])
    cookie = pair[1]
    _ = try await request("/better-auth/get-session")
    return true
  }

  private func request(
    _ path: String,
    method: String = "GET",
    jsonBody: [String: Any]? = nil,
    rawBody: Data? = nil,
    contentType: String? = nil,
    timeout: TimeInterval = 20,
    preserveResponseError: Bool = false
  ) async throws -> (Data, HTTPURLResponse) {
    guard let url = URL(string: origin + path) else { throw Failure.address }
    var req = URLRequest(url: url, timeoutInterval: timeout)
    req.httpMethod = method
    req.setValue(origin, forHTTPHeaderField: "Origin")
    if !cookie.isEmpty { req.setValue(cookie, forHTTPHeaderField: "Cookie") }
    if let rawBody {
      req.httpBody = rawBody
      if let contentType {
        req.setValue(contentType, forHTTPHeaderField: "Content-Type")
      }
    } else if let jsonBody {
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.httpBody = try JSONSerialization.data(withJSONObject: jsonBody)
    }
    let (data, response) = try await http.data(for: req)
    guard let res = response as? HTTPURLResponse else { throw Failure.response }
    if res.statusCode == 401 {
      try clear()
      throw Failure.unauthorized
    }
    if res.statusCode == 409 && !preserveResponseError {
      throw Failure.conflict
    }
    guard res.statusCode == 200 else {
      if !preserveResponseError,
        let problem = try? JSONDecoder().decode(ServerProblemBody.self, from: data),
        let message = problem.message, !message.isEmpty
      {
        throw Failure.server(message)
      }
      throw Failure.response
    }
    return (data, res)
  }

  func login(_ address: String, _ password: String) async throws {
    try configure(address)
    cookie = ""
    let (_, res) = try await request(
      "/better-auth/sign-in/email",
      method: "POST",
      jsonBody: ["password": password],
      preserveResponseError: true)
    guard let token = res.value(forHTTPHeaderField: "Set-Cookie")?.split(separator: ";").first,
      token.wholeMatch(of: /ff_session=[a-f0-9]{64}/) != nil
    else { throw Failure.response }
    try clear()
    var item = query
    item[kSecValueData as String] = try JSONEncoder().encode([origin, String(token)])
    item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw Failure.storage }
    cookie = String(token)
  }

  func list() async throws -> [Row] {
    try await listEntries(EntryQuery(limit: 100))
  }

  func open(_ id: String) async throws -> String {
    let row = try await fetchEntry(id)
    guard let html = row.entries.content else { throw Failure.response }
    let text = html.replacingOccurrences(of: "<[^>]*>", with: " ", options: .regularExpression)
      .replacingOccurrences(of: "&lt;", with: "<").replacingOccurrences(of: "&gt;", with: ">")
      .replacingOccurrences(of: "&quot;", with: "\"").replacingOccurrences(of: "&nbsp;", with: " ")
      .replacingOccurrences(of: "&amp;", with: "&")
    try await markRead([id])
    return text
  }

  func fetchState() async throws -> LocalState {
    let (data, _) = try await request("/local/state")
    return try JSONDecoder().decode(Envelope<LocalState>.self, from: data).data
  }

  func listEntries(_ query: EntryQuery) async throws -> [Row] {
    let (data, _) = try await request(
      "/entries",
      method: "POST",
      jsonBody: query.jsonObject())
    return try JSONDecoder().decode(Envelope<[Row]>.self, from: data).data
  }

  func fetchEntry(_ id: String) async throws -> Row {
    guard UInt64(id) != nil else { throw Failure.response }
    let (data, _) = try await request("/entries?id=" + id)
    let row = try JSONDecoder().decode(Envelope<Row>.self, from: data).data
    guard row.id == id else { throw Failure.response }
    return row
  }

  func markRead(_ ids: [String]) async throws {
    guard !ids.isEmpty else { return }
    _ = try await request("/reads", method: "POST", jsonBody: ["entryIds": ids])
  }

  func markUnread(_ id: String) async throws {
    guard UInt64(id) != nil else { throw Failure.response }
    _ = try await request("/reads", method: "DELETE", jsonBody: ["id": id])
  }

  func markAllRead(feedId: String? = nil, feedIdList: [String]? = nil) async throws {
    var payload: [String: Any] = [:]
    if let feedId { payload["feedId"] = feedId }
    if let feedIdList { payload["feedIdList"] = feedIdList }
    _ = try await request("/reads/all", method: "POST", jsonBody: payload)
  }

  func setStarred(_ id: String, starred: Bool) async throws {
    guard UInt64(id) != nil else { throw Failure.response }
    _ = try await request(
      "/collections",
      method: starred ? "POST" : "DELETE",
      jsonBody: ["id": id])
  }

  func refreshFeeds(feedId: String? = nil) async throws -> RefreshResult {
    var payload: [String: Any] = [:]
    if let feedId { payload["id"] = feedId }
    let (data, _) = try await request(
      "/local/refresh",
      method: "POST",
      jsonBody: payload,
      timeout: 75)
    return try JSONDecoder().decode(Envelope<RefreshResult>.self, from: data).data
  }

  func subscribe(url: String, title: String, category: String) async throws {
    _ = try await request(
      "/subscriptions",
      method: "POST",
      jsonBody: [
        "url": url.trimmingCharacters(in: .whitespacesAndNewlines),
        "title": title.trimmingCharacters(in: .whitespacesAndNewlines),
        "category": category.trimmingCharacters(in: .whitespacesAndNewlines),
      ],
      timeout: 30)
  }

  func updateSubscription(feedId: String, title: String, category: String) async throws {
    _ = try await request(
      "/subscriptions",
      method: "PATCH",
      jsonBody: [
        "feedId": feedId,
        "title": title.trimmingCharacters(in: .whitespacesAndNewlines),
        "category": category.trimmingCharacters(in: .whitespacesAndNewlines),
      ])
  }

  func deleteSubscription(feedId: String) async throws {
    _ = try await request("/subscriptions", method: "DELETE", jsonBody: ["feedId": feedId])
  }

  func importOPML(_ xml: String) async throws -> OPMLImportResult {
    let raw = Data(xml.utf8)
    let (data, _) = try await request(
      "/subscriptions/import",
      method: "POST",
      rawBody: raw,
      contentType: "application/xml",
      timeout: 75)
    return try JSONDecoder().decode(Envelope<OPMLImportResult>.self, from: data).data
  }

  func exportOPML() async throws -> String {
    let (data, _) = try await request("/subscriptions/export", method: "GET", timeout: 30)
    guard let xml = String(data: data, encoding: .utf8) else { throw Failure.response }
    return xml
  }

  func fetchAIPreferences() async throws -> AIPreferences {
    let (data, _) = try await request("/local/ai-languages")
    return try JSONDecoder().decode(AIPreferences.self, from: data)
  }

  func updateAIPreferences(
    action: String? = nil,
    language: String? = nil,
    provider: String? = nil
  ) async throws -> AIPreferences {
    var payload: [String: Any] = [:]
    if let action, let language {
      payload["action"] = action
      payload["language"] = language
    }
    if let provider {
      payload["provider"] = provider
    }
    let (data, _) = try await request(
      "/local/ai-languages",
      method: "PATCH",
      jsonBody: payload)
    return try JSONDecoder().decode(AIPreferences.self, from: data)
  }

  func runAI(
    entryId: String,
    action: String,
    language: String,
    provider: String? = nil,
    start: Int? = nil,
    count: Int? = nil,
    includeTitle: Bool? = nil
  ) async throws -> AIResponse {
    var payload: [String: Any] = [
      "entryId": entryId,
      "action": action,
      "language": language,
    ]
    if let provider, !provider.isEmpty {
      payload["provider"] = provider
    }
    if let start {
      payload["start"] = start
    }
    if let count {
      payload["count"] = count
    }
    if let includeTitle {
      payload["includeTitle"] = includeTitle
    }
    let (data, _) = try await request(
      "/local/ai",
      method: "POST",
      jsonBody: payload,
      timeout: 75)
    return try JSONDecoder().decode(AIResponse.self, from: data)
  }

  // Each response contains the merged article, including ranges cached by other readers.
  static func translateArticle(
    fetch: (_ start: Int, _ count: Int) async throws -> AIResponse,
    onProgress: (AIResponse) -> Void
  ) async throws {
    var start = 0
    var previousCount = 0
    var expectedTotal: Int?
    while true {
      try Task.checkCancellation()
      let response = try await fetch(start, 6)
      try Task.checkCancellation()
      guard response.html != nil else { throw Failure.response }
      // Older servers return the entire article without range metadata.
      if response.done == nil && response.total == nil && response.translatedCount == nil {
        onProgress(response)
        return
      }
      guard let total = response.total, let count = response.translatedCount,
        let done = response.done, expectedTotal == nil || expectedTotal == total,
        count > previousCount, count <= total, done == (count == total)
      else { throw Failure.response }
      onProgress(response)
      if done { return }
      guard let next = response.nextStart, (0..<total).contains(next), next != start else {
        throw Failure.response
      }
      expectedTotal = total
      previousCount = count
      start = next
    }
  }

  func fetchImageData(_ urlString: String) async throws -> Data {
    let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { throw Failure.response }
    let resolvedURL: URL?
    if trimmed.hasPrefix("/") {
      resolvedURL = URL(string: origin + trimmed)
    } else if let direct = URL(string: trimmed) {
      resolvedURL = direct
    } else {
      resolvedURL = nil
    }
    guard let url = resolvedURL else { throw Failure.response }

    if isSameOrigin(url) {
      var req = URLRequest(url: url, timeoutInterval: 25)
      req.setValue(origin, forHTTPHeaderField: "Origin")
      if !cookie.isEmpty { req.setValue(cookie, forHTTPHeaderField: "Cookie") }
      let (data, response) = try await http.data(for: req)
      guard let res = response as? HTTPURLResponse else { throw Failure.response }
      if res.statusCode == 401 {
        try clear()
        throw Failure.unauthorized
      }
      guard res.statusCode == 200 else { throw Failure.response }
      return data
    }

    guard url.scheme?.lowercased() == "https" else { throw Failure.response }
    let (data, response) = try await externalHTTP.data(from: url)
    guard let res = response as? HTTPURLResponse, res.statusCode == 200 else {
      throw Failure.response
    }
    return data
  }

  func logout() async throws {
    do { _ = try await request("/better-auth/sign-out", method: "POST", jsonBody: [:]) } catch {
      try clear()
      throw error
    }
    try clear()
  }
}
