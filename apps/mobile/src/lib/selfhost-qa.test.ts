import { expect, it, vi } from "vitest"

import { selfhostQAFetch } from "./selfhost-qa"

const send = vi.hoisted(() => vi.fn<typeof fetch>())
vi.mock("expo/fetch", () => ({ fetch: send }))
vi.mock("./selfhost-config", () => ({ selfhostQAOrigin: "https://example.org" }))

it("does not send credentials to other origins", async () => {
  for (const url of [
    "https://example.org.example.com",
    "http://example.org",
    "https://example.org:8443",
  ]) {
    await expect(selfhostQAFetch(url)).rejects.toThrow()
  }
  expect(send).not.toHaveBeenCalled()
})

it("uses the native protocol and refuses redirects or ambient cookies", async () => {
  send.mockResolvedValueOnce(new Response())
  await selfhostQAFetch("https://example.org/entries", { headers: { accept: "application/json" } })
  const options = send.mock.calls[0]?.[1]
  expect(options?.redirect).toBe("error")
  expect(options?.credentials).toBe("omit")
  const headers = new Headers(options?.headers)
  expect(headers.get("accept")).toBe("application/json")
  expect(headers.get("x-folo-native")).toBe("android-reader-v1")
  expect(headers.get("expo-origin")).toBe("folo-selfhost-qa://")
})
