import Security
import SwiftUI

struct Row: Decodable, Identifiable {
  struct Entry: Decodable {
    let id, title: String
    let content: String?
  }
  struct Feed: Decodable { let title: String }
  let entries: Entry
  let feeds: Feed
  var read: Bool
  var id: String { entries.id }
}
struct Envelope<T: Decodable>: Decodable { let data: T }
enum Failure: Error { case address, unauthorized, response, storage }

final class Transport: NSObject, URLSessionTaskDelegate {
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
    http = URLSession(configuration: config, delegate: transport, delegateQueue: nil)
  }
  private var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
      kSecAttrAccount as String: "session",
    ]
  }
  func clear() throws {
    cookie = ""
    let status = SecItemDelete(query as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.storage }
  }
  private func configure(_ address: String) throws {
    guard let parts = URLComponents(string: address), parts.scheme == "https",
      let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
      parts.query == nil, parts.fragment == nil, ["", "/"].contains(parts.path),
      let url = parts.url, !address.contains("\\")
    else { throw Failure.address }
    origin = String(url.absoluteString.dropLast(parts.path.count))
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
  private func request(_ path: String, _ body: [String: Any]? = nil) async throws -> (
    Data, HTTPURLResponse
  ) {
    guard let url = URL(string: origin + path) else { throw Failure.address }
    var req = URLRequest(url: url)
    req.setValue(origin, forHTTPHeaderField: "Origin")
    if !cookie.isEmpty { req.setValue(cookie, forHTTPHeaderField: "Cookie") }
    if let body {
      req.httpMethod = "POST"
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    let (data, response) = try await http.data(for: req)
    guard let res = response as? HTTPURLResponse else { throw Failure.response }
    if res.statusCode == 401 {
      try clear()
      throw Failure.unauthorized
    }
    guard res.statusCode == 200 else { throw Failure.response }
    return (data, res)
  }
  func login(_ address: String, _ password: String) async throws {
    try configure(address)
    cookie = ""
    let (_, res) = try await request("/better-auth/sign-in/email", ["password": password])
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
    let (data, _) = try await request("/entries", ["limit": 100])
    return try JSONDecoder().decode(Envelope<[Row]>.self, from: data).data
  }
  func open(_ id: String) async throws -> String {
    guard UInt64(id) != nil else { throw Failure.response }
    let (data, _) = try await request("/entries?id=" + id)
    let row = try JSONDecoder().decode(Envelope<Row>.self, from: data).data
    guard row.id == id, let html = row.entries.content else { throw Failure.response }
    let text = html.replacingOccurrences(of: "<[^>]*>", with: " ", options: .regularExpression)
      .replacingOccurrences(of: "&lt;", with: "<").replacingOccurrences(of: "&gt;", with: ">")
      .replacingOccurrences(of: "&quot;", with: "\"").replacingOccurrences(of: "&nbsp;", with: " ")
      .replacingOccurrences(of: "&amp;", with: "&")
    _ = try await request("/reads", ["entryIds": [id]])
    return text
  }
  func logout() async throws {
    do { _ = try await request("/better-auth/sign-out", [:]) } catch {
      try clear()
      throw error
    }
    try clear()
  }
}
