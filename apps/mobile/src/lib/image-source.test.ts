import { describe, expect, test } from "vitest"

import {
  buildSelfhostImageHeaders,
  isSameOriginAsApi,
  isSelfhostLocalIconPath,
  resolveImageUri,
  resolveSelfhostSiteFavicon,
} from "./image-source"

describe("image-source helpers", () => {
  test("resolves root-relative selfhost image paths against API_URL", () => {
    expect(resolveImageUri("/local/icon/12", "https://reader.example.com", true)).toBe(
      "https://reader.example.com/local/icon/12",
    )
    expect(resolveImageUri("/media/abc123", "https://reader.example.com/", true)).toBe(
      "https://reader.example.com/media/abc123",
    )
  })

  test("does not rewrite protocol-relative URLs or non-selfhost relative paths", () => {
    expect(resolveImageUri("//cdn.example.com/a.png", "https://reader.example.com", true)).toBe(
      "//cdn.example.com/a.png",
    )
    expect(resolveImageUri("/local/icon/12", "https://api.example.com", false)).toBe(
      "/local/icon/12",
    )
  })

  test("upgrades http URLs to https", () => {
    expect(resolveImageUri("http://example.com/a.png", "https://reader.example.com", true)).toBe(
      "https://example.com/a.png",
    )
    expect(resolveImageUri("https://example.com/a.png", "https://reader.example.com", false)).toBe(
      "https://example.com/a.png",
    )
  })

  test("checks same origin safely", () => {
    expect(
      isSameOriginAsApi("https://reader.example.com/media/1", "https://reader.example.com"),
    ).toBe(true)
    expect(isSameOriginAsApi("https://other.example.com/a.png", "https://reader.example.com")).toBe(
      false,
    )
    expect(isSameOriginAsApi("not-a-url", "https://reader.example.com")).toBe(false)
    expect(isSameOriginAsApi("https://reader.example.com/a.png", "")).toBe(false)
  })

  test("identifies selfhost placeholder local icon paths", () => {
    expect(isSelfhostLocalIconPath("/local/icon/0")).toBe(true)
    expect(isSelfhostLocalIconPath("/local/icon/42")).toBe(true)
    expect(isSelfhostLocalIconPath("/local/icon/abc")).toBe(false)
    expect(isSelfhostLocalIconPath("https://reader.example.com/local/icon/1")).toBe(false)
    expect(isSelfhostLocalIconPath(null)).toBe(false)
  })

  test("builds native selfhost image headers without Origin or Referer", () => {
    expect(
      buildSelfhostImageHeaders({
        sourceHeaders: {
          Referer: "https://reader.example.com/",
          Origin: "https://reader.example.com",
          Accept: "image/*",
        },
        cookie: "folo-selfhost.session_token=abc",
        nativeHeader: "android-reader-v1",
        expoOrigin: "folo-selfhost-qa://",
      }),
    ).toEqual({
      Accept: "image/*",
      "x-folo-native": "android-reader-v1",
      "expo-origin": "folo-selfhost-qa://",
      cookie: "folo-selfhost.session_token=abc",
    })
  })

  test("derives direct https favicon URLs for http/https site URLs only", () => {
    expect(resolveSelfhostSiteFavicon("https://github.com/google-gemini/gemini-skills")).toBe(
      "https://github.com/favicon.ico",
    )
    expect(resolveSelfhostSiteFavicon("http://sspai.com/feed")).toBe(
      "https://sspai.com/favicon.ico",
    )
    expect(resolveSelfhostSiteFavicon("mailto:test@example.com")).toBeUndefined()
    expect(resolveSelfhostSiteFavicon("not-a-url")).toBeUndefined()
    expect(resolveSelfhostSiteFavicon("")).toBeUndefined()
  })
})
