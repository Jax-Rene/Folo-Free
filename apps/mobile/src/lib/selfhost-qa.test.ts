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
  expect(options?.redirect).toBe("manual")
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

it("treats 3xx and misbehaving redirects as incompatible without following", async () => {
  send.mockClear()
  send.mockResolvedValueOnce(
    new Response(null, { status: 302, headers: { location: "https://other.example/login" } }),
  )
  expect(await checkQAOrigin("https://example.org")).toEqual({ ok: false, error: "incompatible" })
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual", credentials: "omit" })
  for (const spoofed of [
    { redirected: true, url: "https://example.org/better-auth/get-session" },
    { redirected: false, url: "https://other.example/better-auth/get-session" },
  ]) {
    send.mockResolvedValueOnce({
      status: 401,
      ...spoofed,
      headers: new Headers({ "x-folo-native": "android-reader-v1" }),
    } as unknown as Response)
    expect(await checkQAOrigin("https://example.org")).toEqual({ ok: false, error: "incompatible" })
  }
})

it("aborts on timeout via the probe signal without accepting or writing", async () => {
  send.mockClear()
  vi.useFakeTimers()
  const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(new Error("timeout")), ms)
    return controller.signal
  })
  try {
    send.mockImplementationOnce(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal
          if (signal) signal.addEventListener("abort", () => reject(signal.reason), { once: true })
        }),
    )
    const pending = checkQAOrigin("https://example.org")
    const options = send.mock.calls[0]?.[1]
    expect(options?.signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await pending).toEqual({ ok: false, error: "network" })
    expect(timeoutSpy).toHaveBeenCalledWith(10_000)
    expect(options?.signal?.aborted).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(options?.method).toBeUndefined()
    expect(options?.body).toBeUndefined()
  } finally {
    timeoutSpy.mockRestore()
    vi.useRealTimers()
  }
})

it("treats 5xx responses as temporarily unavailable without reading bodies", async () => {
  send.mockClear()

  for (const status of [500, 502, 503]) {
    const text = vi.fn(() => new Promise<string>(() => {}))
    const cancel = vi.fn(async () => {})
    send.mockResolvedValueOnce({
      status,
      redirected: false,
      url: "https://example.org/better-auth/get-session",
      headers: new Headers(),
      text,
      body: { cancel },
    } as unknown as Response)

    expect(await checkQAOrigin("https://example.org")).toEqual({
      ok: false,
      error: "unavailable",
    })
    expect(text).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledTimes(1)
  }

  expect(send.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual", credentials: "omit" })
})

it("treats 429 responses as temporarily unavailable while keeping redirected errors incompatible", async () => {
  send.mockClear()

  const cancel = vi.fn(async () => {})
  send.mockResolvedValueOnce({
    status: 429,
    redirected: false,
    url: "https://example.org/better-auth/get-session",
    headers: new Headers(),
    body: { cancel },
  } as unknown as Response)
  expect(await checkQAOrigin("https://example.org")).toEqual({
    ok: false,
    error: "unavailable",
  })
  expect(cancel).toHaveBeenCalledTimes(1)

  send.mockResolvedValueOnce(new Response(null, { status: 429 }))
  expect(await probeQAOrigin("https://example.org")).toBe(false)

  for (const spoofed of [
    { status: 503, redirected: true, url: "https://example.org/better-auth/get-session" },
    { status: 429, redirected: false, url: "https://other.example/better-auth/get-session" },
  ]) {
    send.mockResolvedValueOnce({
      ...spoofed,
      headers: new Headers(),
    } as unknown as Response)
    expect(await checkQAOrigin("https://example.org")).toEqual({
      ok: false,
      error: "incompatible",
    })
  }
})
