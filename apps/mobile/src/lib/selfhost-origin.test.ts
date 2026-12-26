import { describe, expect, it } from "vitest"

import { parseQAOrigin } from "./selfhost-origin"

describe("QA server setup", () => {
  it.each([
    [" https://example.org:8443/ ", "https://example.org:8443"],
    ["https://Example.ORG", "https://example.org"],
    ["HTTPS://Example.ORG/", "https://example.org"],
    ["https://example.org:443", "https://example.org"],
    ["https://Example.ORG:443/", "https://example.org"],
    ["https://Example.ORG:8443/", "https://example.org:8443"],
    ["https://[2001:DB8::1]:443/", "https://[2001:db8::1]"],
  ])("normalizes valid HTTPS origin %s", (value, expected) => {
    expect(parseQAOrigin(value)).toBe(expected)
  })

  it.each([
    "",
    "   ",
    "example.org",
    "http://example.org",
    "http://example.org:443",
    "https://invalid",
    "https://a.invalid",
    "https://a.invalid.",
    "https://A.INVALID:443/",
    "https://example.org/path",
    "https://example.org:443/path",
    "https://example.org//",
    "https://example.org/.",
    "https://example.org/..",
    "https://example.org?q",
    "https://example.org?",
    "https://example.org:443?q",
    "https://user@example.org",
    "https://user:pass@example.org:443",
    "https://@example.org",
    "https://:@example.org",
    "https://example.org#x",
    "https://example.org#",
    "https://example.org:443#x",
    "https://example.org:",
    "https://example.org:0",
    "https://example.org:65536",
    "https://ex\tample.org",
    "https:\\\\example.org",
  ])("rejects %s", (value) => {
    expect(parseQAOrigin(value)).toBeNull()
  })
})
