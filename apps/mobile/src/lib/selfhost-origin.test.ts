import { describe, expect, it } from "vitest"

import { parseQAOrigin } from "./selfhost-origin"

describe("QA server setup", () => {
  it("keeps only a canonical HTTPS origin", () => {
    expect(parseQAOrigin(" https://example.org:8443/ ")).toBe("https://example.org:8443")
  })

  it.each([
    "",
    "http://example.org",
    "https://a.invalid",
    "https://a.invalid.",
    "https://example.org/path",
    "https://example.org?q",
    "https://user@example.org",
    "https://example.org#x",
  ])("rejects %s", (value) => {
    expect(parseQAOrigin(value)).toBeNull()
  })
})
