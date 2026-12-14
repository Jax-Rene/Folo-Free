import Foundation

@main
struct Fixture {
  @MainActor static func main() async {
    do {
      let input = try JSONDecoder().decode(
        [String: String].self, from: FileHandle.standardInput.readDataToEndOfFile())
      let client = Reader(
        transport: Transport(Data(base64Encoded: input["cert"]!)!),
        service: "dev.jaxrene.folo.fixture." + input["scope"]!)
      let origin = input["origin"]!
      switch input["phase"] {
      case "login":
        do {
          try await client.login("http://127.0.0.1", "")
          exit(2)
        } catch Failure.address {}
        do {
          try await client.login(origin, "redirect")
          exit(3)
        } catch Failure.response {}
        do {
          try await client.login(origin, "wrong")
          exit(4)
        } catch Failure.unauthorized {}
        try await client.login(origin, input["password"]!)
      case "resume":
        guard try await client.restore(), client.origin == origin else { exit(5) }
        let rows = try await client.list()
        guard rows.count == 1, !rows[0].read, rows[0].entries.title == "Isolated article",
          try await client.open(rows[0].id).contains("Rendered fixture paragraph"),
          try await client.list().first?.read == true
        else { exit(6) }
        try await client.logout()
      default:
        if try await client.restore() { exit(7) }
      }
    } catch {
      print("Fixture failed", type(of: error), error as? Failure as Any)
      exit(1)
    }
  }
}
