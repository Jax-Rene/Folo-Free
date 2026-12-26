import { expect, it, vi } from "vitest"

import { checkQAOrigin, probeQAOrigin, selfhostQAFetch } from "./selfhost-qa"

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

it("requires a compatible native reader before saving an HTTPS address", async () => {
  send.mockClear()
  expect(await probeQAOrigin("http://example.org")).toBe(false)
  expect(send).not.toHaveBeenCalled()
  send.mockResolvedValueOnce(new Response(null, { status: 401 }))
  expect(await probeQAOrigin("https://example.org")).toBe(false)
  send.mockResolvedValueOnce(
    new Response(null, {
      status: 401,
      headers: { "x-folo-native": "android-reader-v1" },
    }),
  )
  expect(await probeQAOrigin("https://example.org")).toBe(true)
  const options = send.mock.calls[0]?.[1]
  expect(options?.credentials).toBe("omit")
  expect(options?.redirect).toBe("error")
  expect(new Headers(options?.headers).has("cookie")).toBe(false)
})

it("distinguishes invalid address, incompatible service, and network failure", async () => {
  send.mockClear()
  expect(await checkQAOrigin("http://example.org")).toEqual({ ok: false, error: "invalid" })
  expect(await checkQAOrigin("https://example.org/path")).toEqual({ ok: false, error: "invalid" })
  expect(send).not.toHaveBeenCalled()

  send.mockResolvedValueOnce(new Response(null, { status: 404 }))
  expect(await checkQAOrigin("https://example.org")).toEqual({ ok: false, error: "incompatible" })

  send.mockResolvedValueOnce(
    new Response(null, {
      status: 401,
      headers: { "x-folo-native": "other-client" },
    }),
  )
  expect(await checkQAOrigin("https://example.org")).toEqual({ ok: false, error: "incompatible" })

  send.mockRejectedValueOnce(new TypeError("Network request failed"))
  expect(await checkQAOrigin("https://example.org")).toEqual({ ok: false, error: "network" })

  send.mockResolvedValueOnce(
    new Response(null, {
      status: 401,
      headers: { "x-folo-native": "android-reader-v1" },
    }),
  )
  expect(await checkQAOrigin("https://Example.ORG:443/")).toEqual({
    ok: true,
    origin: "https://example.org",
  })
  expect(send.mock.lastCall?.[0]).toBe("https://example.org/better-auth/get-session")
})

it("evaluates compatibility without reading unbounded response bodies and disposes them", async () => {
  send.mockClear()

  const incompatibleText = vi.fn(() => new Promise<string>(() => {}))
  const incompatibleCancel = vi.fn(async () => {})
  send.mockResolvedValueOnce({
    status: 200,
    headers: new Headers(),
    text: incompatibleText,
    body: { cancel: incompatibleCancel },
  } as unknown as Response)
  expect(await checkQAOrigin("https://example.org")).toEqual({ ok: false, error: "incompatible" })
  expect(incompatibleText).not.toHaveBeenCalled()
  expect(incompatibleCancel).toHaveBeenCalledTimes(1)

  const compatibleText = vi.fn(() => new Promise<string>(() => {}))
  const compatibleCancel = vi.fn(async () => {})
  send.mockResolvedValueOnce({
    status: 401,
    headers: new Headers({ "x-folo-native": "android-reader-v1" }),
    text: compatibleText,
    body: { cancel: compatibleCancel },
  } as unknown as Response)
  expect(await checkQAOrigin("https://example.org")).toEqual({
    ok: true,
    origin: "https://example.org",
  })
  expect(compatibleText).not.toHaveBeenCalled()
  expect(compatibleCancel).toHaveBeenCalledTimes(1)
})

it("ignores body cancellation failures without changing the compatibility decision", async () => {
  send.mockClear()

  send.mockResolvedValueOnce({
    status: 401,
    headers: new Headers({ "x-folo-native": "android-reader-v1" }),
    body: { cancel: vi.fn(() => Promise.reject(new Error("cancel rejected"))) },
  } as unknown as Response)
  expect(await checkQAOrigin("https://example.org")).toEqual({
    ok: true,
    origin: "https://example.org",
  })

  send.mockResolvedValueOnce({
    status: 404,
    headers: new Headers(),
    body: {
      cancel: vi.fn(() => {
        throw new Error("stream locked")
      }),
    },
  } as unknown as Response)
  expect(await checkQAOrigin("https://example.org")).toEqual({ ok: false, error: "incompatible" })
})
