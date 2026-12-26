import { describe, expect, it, vi } from "vitest"

import {
  buildSelfhostTempMediaFilename,
  createSelfhostMediaDataUriLoader,
  fetchSelfhostProtectedMediaOutcome,
  parseAllowedSelfhostImageType,
  resolveSelfhostProtectedMediaUrl,
  runWithSelfhostProtectedMediaFile,
  SELFHOST_MEDIA_TIMEOUT_MS,
} from "./selfhost-media"

const ORIGIN = "https://reader.example.org"
const NATIVE_HEADER = "android-reader-v1"
const EXPO_ORIGIN = "folo-selfhost-qa://"

const makeImageResponse = (
  bytes: Uint8Array,
  init?: {
    status?: number
    contentType?: string
    contentLength?: string
    url?: string
    redirected?: boolean
  },
): Response => {
  const headers = new Headers()
  if (init?.contentType !== undefined) {
    headers.set("content-type", init.contentType)
  } else {
    headers.set("content-type", "image/png")
  }
  if (init?.contentLength !== undefined) {
    headers.set("content-length", init.contentLength)
  }

  return {
    ok: (init?.status ?? 200) >= 200 && (init?.status ?? 200) < 300,
    status: init?.status ?? 200,
    redirected: init?.redirected ?? false,
    url: init?.url ?? `${ORIGIN}/media/sample`,
    headers,
    arrayBuffer: async () => bytes.slice().buffer,
  } as unknown as Response
}

describe("resolveSelfhostProtectedMediaUrl", () => {
  it("accepts only selfhost origin /media/ paths and root-relative /media/ paths", () => {
    expect(resolveSelfhostProtectedMediaUrl(`${ORIGIN}/media/abc123`, ORIGIN, true)).toBe(
      `${ORIGIN}/media/abc123`,
    )
    expect(resolveSelfhostProtectedMediaUrl("/media/abc123?w=800", ORIGIN, true)).toBe(
      `${ORIGIN}/media/abc123?w=800`,
    )
  })

  it("rejects non-selfhost mode, other origins, non-/media/ paths, and traversal", () => {
    expect(resolveSelfhostProtectedMediaUrl(`${ORIGIN}/media/abc123`, ORIGIN, false)).toBeNull()
    expect(resolveSelfhostProtectedMediaUrl(`${ORIGIN}/media/abc123`, null, true)).toBeNull()
    expect(
      resolveSelfhostProtectedMediaUrl("https://other.example.org/media/abc123", ORIGIN, true),
    ).toBeNull()
    expect(
      resolveSelfhostProtectedMediaUrl("http://reader.example.org/media/abc123", ORIGIN, true),
    ).toBeNull()
    expect(resolveSelfhostProtectedMediaUrl(`${ORIGIN}/api/media/abc123`, ORIGIN, true)).toBeNull()
    expect(resolveSelfhostProtectedMediaUrl(`${ORIGIN}/media/`, ORIGIN, true)).toBeNull()
    expect(resolveSelfhostProtectedMediaUrl(`${ORIGIN}/media/../secret`, ORIGIN, true)).toBeNull()
    expect(
      resolveSelfhostProtectedMediaUrl(`${ORIGIN}/media/%2e%2e/secret`, ORIGIN, true),
    ).toBeNull()
    expect(
      resolveSelfhostProtectedMediaUrl("//reader.example.org/media/abc123", ORIGIN, true),
    ).toBeNull()
  })
})

describe("parseAllowedSelfhostImageType", () => {
  it("allowlists only supported raster image MIME types", () => {
    expect(parseAllowedSelfhostImageType("image/png; charset=binary")).toEqual({
      mimeType: "image/png",
      extension: "png",
    })
    expect(parseAllowedSelfhostImageType("IMAGE/JPEG")).toEqual({
      mimeType: "image/jpeg",
      extension: "jpg",
    })
    expect(parseAllowedSelfhostImageType("image/webp")).toEqual({
      mimeType: "image/webp",
      extension: "webp",
    })
    expect(parseAllowedSelfhostImageType("image/avif")).toEqual({
      mimeType: "image/avif",
      extension: "avif",
    })
    expect(parseAllowedSelfhostImageType("image/gif")).toEqual({
      mimeType: "image/gif",
      extension: "gif",
    })
    expect(parseAllowedSelfhostImageType("image/svg+xml")).toBeNull()
    expect(parseAllowedSelfhostImageType("text/html")).toBeNull()
    expect(parseAllowedSelfhostImageType(null)).toBeNull()
  })
})

describe("fetchSelfhostProtectedMediaOutcome", () => {
  it("sends trusted headers with redirect: error only to the selfhost origin", async () => {
    const fetchFn = vi.fn(async () => makeImageResponse(new Uint8Array([1, 2, 3, 4])))

    const outcome = await fetchSelfhostProtectedMediaOutcome({
      url: "/media/photo-1",
      origin: ORIGIN,
      isSelfhost: true,
      fetchFn: fetchFn as unknown as typeof globalThis.fetch,
      getCookie: () => "folo-selfhost.session_token=user-a",
      nativeHeader: NATIVE_HEADER,
      expoOrigin: EXPO_ORIGIN,
    })

    expect(outcome.ok).toBe(true)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(fetchFn).toHaveBeenCalledWith(`${ORIGIN}/media/photo-1`, {
      headers: {
        "x-folo-native": NATIVE_HEADER,
        "expo-origin": EXPO_ORIGIN,
        cookie: "folo-selfhost.session_token=user-a",
      },
      credentials: "omit",
      redirect: "error",
      signal: expect.any(AbortSignal),
    })
  })

  it("never calls fetch for external origins or when logged out", async () => {
    const fetchFn = vi.fn()

    const externalOutcome = await fetchSelfhostProtectedMediaOutcome({
      url: "https://cdn.example.net/media/photo.png",
      origin: ORIGIN,
      isSelfhost: true,
      fetchFn: fetchFn as unknown as typeof globalThis.fetch,
      getCookie: () => "folo-selfhost.session_token=user-a",
      nativeHeader: NATIVE_HEADER,
      expoOrigin: EXPO_ORIGIN,
    })
    expect(externalOutcome).toEqual({ ok: false, reason: "ineligible" })

    const loggedOutOutcome = await fetchSelfhostProtectedMediaOutcome({
      url: `${ORIGIN}/media/photo-1`,
      origin: ORIGIN,
      isSelfhost: true,
      fetchFn: fetchFn as unknown as typeof globalThis.fetch,
      getCookie: () => "",
      nativeHeader: NATIVE_HEADER,
      expoOrigin: EXPO_ORIGIN,
    })
    expect(loggedOutOutcome).toEqual({ ok: false, reason: "unauthenticated" })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it("rejects redirects, unsupported formats, empty bodies, and oversized responses", async () => {
    const redirected = await fetchSelfhostProtectedMediaOutcome({
      url: `${ORIGIN}/media/1`,
      origin: ORIGIN,
      isSelfhost: true,
      fetchFn: (async () =>
        makeImageResponse(new Uint8Array([1]), {
          redirected: true,
          url: "https://evil.example.net/media/1",
        })) as unknown as typeof globalThis.fetch,
      getCookie: () => "session=a",
      nativeHeader: NATIVE_HEADER,
      expoOrigin: EXPO_ORIGIN,
    })
    expect(redirected).toMatchObject({ ok: false, reason: "redirected" })

    const svg = await fetchSelfhostProtectedMediaOutcome({
      url: `${ORIGIN}/media/2`,
      origin: ORIGIN,
      isSelfhost: true,
      fetchFn: (async () =>
        makeImageResponse(new Uint8Array([1, 2]), {
          contentType: "image/svg+xml",
        })) as unknown as typeof globalThis.fetch,
      getCookie: () => "session=a",
      nativeHeader: NATIVE_HEADER,
      expoOrigin: EXPO_ORIGIN,
    })
    expect(svg).toEqual({ ok: false, reason: "unsupported_type" })

    const arrayBufferSpy = vi.fn(async () => new Uint8Array(64).buffer)
    const declaredTooLarge = await fetchSelfhostProtectedMediaOutcome({
      url: `${ORIGIN}/media/3`,
      origin: ORIGIN,
      isSelfhost: true,
      maxBytes: 16,
      fetchFn: (async () => ({
        ...makeImageResponse(new Uint8Array(64), { contentLength: "64" }),
        arrayBuffer: arrayBufferSpy,
      })) as unknown as typeof globalThis.fetch,
      getCookie: () => "session=a",
      nativeHeader: NATIVE_HEADER,
      expoOrigin: EXPO_ORIGIN,
    })
    expect(declaredTooLarge).toEqual({ ok: false, reason: "too_large" })
    expect(arrayBufferSpy).not.toHaveBeenCalled()

    const actualTooLarge = await fetchSelfhostProtectedMediaOutcome({
      url: `${ORIGIN}/media/4`,
      origin: ORIGIN,
      isSelfhost: true,
      maxBytes: 4,
      fetchFn: (async () =>
        makeImageResponse(new Uint8Array([1, 2, 3, 4, 5]))) as unknown as typeof globalThis.fetch,
      getCookie: () => "session=a",
      nativeHeader: NATIVE_HEADER,
      expoOrigin: EXPO_ORIGIN,
    })
    expect(actualTooLarge).toEqual({ ok: false, reason: "too_large" })
  })

  it("stops streaming reads early and cancels the stream before allocating oversized payloads", async () => {
    let chunksPulled = 0
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1
        controller.enqueue(new Uint8Array(4))
      },
      cancel() {
        cancelled = true
      },
    })

    const outcome = await fetchSelfhostProtectedMediaOutcome({
      url: `${ORIGIN}/media/huge-stream`,
      origin: ORIGIN,
      isSelfhost: true,
      maxBytes: 6,
      fetchFn: (async () => ({
        ...makeImageResponse(new Uint8Array()),
        body: stream,
      })) as unknown as typeof globalThis.fetch,
      getCookie: () => "session=a",
      nativeHeader: NATIVE_HEADER,
      expoOrigin: EXPO_ORIGIN,
    })

    expect(outcome).toEqual({ ok: false, reason: "too_large" })
    expect(cancelled).toBe(true)
    expect(chunksPulled).toBeLessThanOrEqual(3)
  })
})

describe("createSelfhostMediaDataUriLoader", () => {
  it("enforces total byte budget with LRU eviction", async () => {
    const payload = new Uint8Array(30) // 40 base64 chars + 22 prefix = 62 bytes per data URI
    const fetchFn = vi.fn(async (url: string) => makeImageResponse(payload, { url: String(url) }))

    const loader = createSelfhostMediaDataUriLoader({
      origin: () => ORIGIN,
      isSelfhost: () => true,
      fetchFn: fetchFn as unknown as typeof globalThis.fetch,
      getCookie: () => "session=user-a",
      nativeHeader: NATIVE_HEADER,
      expoOrigin: EXPO_ORIGIN,
      maxCacheBytes: 130, // Fits at most 2 entries (2 * 62 = 124 <= 130)
      maxCacheEntries: 10,
    })

    const first = await loader.load(`${ORIGIN}/media/a`)
    const second = await loader.load(`${ORIGIN}/media/b`)
    expect(first).toMatch(/^data:image\/png;base64,/)
    expect(second).toMatch(/^data:image\/png;base64,/)
    expect(loader.getStats().entries).toBe(2)
    expect(loader.getStats().bytes).toBeLessThanOrEqual(130)

    // Touch /media/a so /media/b becomes the least-recently-used entry
    await loader.load(`${ORIGIN}/media/a`)
    expect(fetchFn).toHaveBeenCalledTimes(2)

    await loader.load(`${ORIGIN}/media/c`)
    expect(loader.getStats().entries).toBe(2)
    expect(loader.getStats().bytes).toBeLessThanOrEqual(130)
    expect(fetchFn).toHaveBeenCalledTimes(3)

    // /media/a should still be cached while /media/b was evicted
    await loader.load(`${ORIGIN}/media/a`)
    expect(fetchFn).toHaveBeenCalledTimes(3)
    await loader.load(`${ORIGIN}/media/b`)
    expect(fetchFn).toHaveBeenCalledTimes(4)
  })

  it("clears cached media on logout and prevents cross-account leakage on account change", async () => {
    let cookie = "session=user-a"
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      const isUserA = headers.get("cookie") === "session=user-a"
      return makeImageResponse(new Uint8Array(isUserA ? [1, 1, 1] : [2, 2, 2]))
    })

    const loader = createSelfhostMediaDataUriLoader({
      origin: () => ORIGIN,
      isSelfhost: () => true,
      fetchFn: fetchFn as unknown as typeof globalThis.fetch,
      getCookie: () => cookie,
      nativeHeader: NATIVE_HEADER,
      expoOrigin: EXPO_ORIGIN,
    })

    const userAMedia = await loader.load(`${ORIGIN}/media/private`)
    expect(userAMedia).toBe("data:image/png;base64,AQEB")
    expect(loader.getStats().entries).toBe(1)

    // Account switch directly from user A to user B must never return user A's cached data
    cookie = "session=user-b"
    const userBMedia = await loader.load(`${ORIGIN}/media/private`)
    expect(userBMedia).toBe("data:image/png;base64,AgIC")
    expect(fetchFn).toHaveBeenCalledTimes(2)

    // Logout clears cache and returns null without hitting the network
    cookie = ""
    const loggedOutMedia = await loader.load(`${ORIGIN}/media/private`)
    expect(loggedOutMedia).toBeNull()
    expect(loader.getStats()).toEqual({ entries: 0, bytes: 0 })
    expect(fetchFn).toHaveBeenCalledTimes(2)
  })

  it("discards in-flight private media if logout or account switch happens mid-request", async () => {
    let cookie = "session=user-a"
    const resolvers: ((response: Response) => void)[] = []
    let notifyFetchStarted: (() => void) | null = null
    const waitForNextFetch = () =>
      new Promise<void>((resolve) => {
        notifyFetchStarted = resolve
      })

    const fetchFn = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolvers.push(resolve)
          notifyFetchStarted?.()
          notifyFetchStarted = null
        }),
    )

    const loader = createSelfhostMediaDataUriLoader({
      origin: () => ORIGIN,
      isSelfhost: () => true,
      fetchFn: fetchFn as unknown as typeof globalThis.fetch,
      getCookie: () => cookie,
      nativeHeader: NATIVE_HEADER,
      expoOrigin: EXPO_ORIGIN,
    })

    const firstFetchStarted = waitForNextFetch()
    const pendingUserA = loader.load(`${ORIGIN}/media/secret`)
    await firstFetchStarted
    expect(fetchFn).toHaveBeenCalledTimes(1)

    // Switch account mid-flight: user B must not reuse user A's in-flight promise
    cookie = "session=user-b"
    const secondFetchStarted = waitForNextFetch()
    const pendingUserB = loader.load(`${ORIGIN}/media/secret`)
    await secondFetchStarted
    expect(fetchFn).toHaveBeenCalledTimes(2)

    resolvers[1]!(makeImageResponse(new Uint8Array([2, 2, 2])))
    expect(await pendingUserB).toBe("data:image/png;base64,AgIC")

    // Late completion of user A's request must return null and never overwrite user B's cache
    resolvers[0]!(makeImageResponse(new Uint8Array([1, 1, 1])))
    expect(await pendingUserA).toBeNull()
    expect(await loader.load(`${ORIGIN}/media/secret`)).toBe("data:image/png;base64,AgIC")
    expect(fetchFn).toHaveBeenCalledTimes(2)

    // Logout mid-flight also discards the response and leaves cache empty
    cookie = "session=user-c"
    const thirdFetchStarted = waitForNextFetch()
    const pendingUserC = loader.load(`${ORIGIN}/media/secret`)
    await thirdFetchStarted
    cookie = ""
    resolvers[2]!(makeImageResponse(new Uint8Array([9, 9, 9])))
    expect(await pendingUserC).toBeNull()
    expect(loader.getStats()).toEqual({ entries: 0, bytes: 0 })
  })

  it("evicts cached private media on 401/403 responses", async () => {
    let authorized = true
    const fetchFn = vi.fn(async (url: string) =>
      authorized
        ? makeImageResponse(new Uint8Array([1, 2, 3]), { url })
        : makeImageResponse(new Uint8Array(), { status: 401, url }),
    )

    const loader = createSelfhostMediaDataUriLoader({
      origin: () => ORIGIN,
      isSelfhost: () => true,
      fetchFn: fetchFn as unknown as typeof globalThis.fetch,
      getCookie: () => "session=user-a",
      nativeHeader: NATIVE_HEADER,
      expoOrigin: EXPO_ORIGIN,
    })

    expect(await loader.load(`${ORIGIN}/media/a`)).toMatch(/^data:image\/png;base64,/)
    expect(loader.getStats().entries).toBe(1)

    authorized = false
    expect(await loader.load(`${ORIGIN}/media/b`)).toBeNull()
    expect(loader.getStats()).toEqual({ entries: 0, bytes: 0 })
  })

  it("times out a hung fetch that ignores abort, discards late responses, and allows retry", async () => {
    vi.useFakeTimers()
    try {
      let firstSignal: AbortSignal | undefined
      let resolveFirstFetch: ((response: Response) => void) | null = null
      let notifyFirstFetchStarted: (() => void) | null = null
      const firstFetchStarted = new Promise<void>((resolve) => {
        notifyFirstFetchStarted = resolve
      })
      const lateBodyCancel = vi.fn(async () => {})
      let attempt = 0

      const fetchFn = vi.fn((_url: string, init?: RequestInit) => {
        attempt += 1
        if (attempt === 1) {
          firstSignal = init?.signal ?? undefined
          notifyFirstFetchStarted?.()
          return new Promise<Response>((resolve) => {
            resolveFirstFetch = resolve
          })
        }
        return Promise.resolve(makeImageResponse(new Uint8Array([4, 5, 6])))
      })

      const loader = createSelfhostMediaDataUriLoader({
        origin: () => ORIGIN,
        isSelfhost: () => true,
        fetchFn: fetchFn as unknown as typeof globalThis.fetch,
        getCookie: () => "session=user-a",
        nativeHeader: NATIVE_HEADER,
        expoOrigin: EXPO_ORIGIN,
      })

      const firstLoad = loader.load(`${ORIGIN}/media/hung-fetch`)
      await firstFetchStarted
      expect(fetchFn).toHaveBeenCalledTimes(1)
      expect(firstSignal?.aborted).toBe(false)

      await vi.advanceTimersByTimeAsync(SELFHOST_MEDIA_TIMEOUT_MS)

      expect(firstSignal?.aborted).toBe(true)
      expect(await firstLoad).toBeNull()
      expect(vi.getTimerCount()).toBe(0)
      expect(loader.getStats()).toEqual({ entries: 0, bytes: 0 })

      // Late completion from the ignored-abort fetch must be disposed and never cached
      resolveFirstFetch!({
        ...makeImageResponse(new Uint8Array([9, 9, 9])),
        body: { cancel: lateBodyCancel } as unknown as ReadableStream<Uint8Array>,
      } as unknown as Response)
      await vi.advanceTimersByTimeAsync(0)
      expect(lateBodyCancel).toHaveBeenCalledTimes(1)
      expect(loader.getStats()).toEqual({ entries: 0, bytes: 0 })

      // Retry must not be blocked by stale in-flight state
      const retryLoad = await loader.load(`${ORIGIN}/media/hung-fetch`)
      expect(retryLoad).toBe("data:image/png;base64,BAUG")
      expect(fetchFn).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it("times out a hung streaming body read, cancels the stream, and allows retry", async () => {
    vi.useFakeTimers()
    try {
      let resolveStuckRead: ((value: { done: boolean; value?: Uint8Array }) => void) | null = null
      let notifyReadStarted: (() => void) | null = null
      const readStarted = new Promise<void>((resolve) => {
        notifyReadStarted = resolve
      })
      const cancelSpy = vi.fn(async () => {})
      const releaseLockSpy = vi.fn()
      let attempt = 0

      const fetchFn = vi.fn(async () => {
        attempt += 1
        if (attempt === 1) {
          const reader = {
            read: vi.fn(() => {
              notifyReadStarted?.()
              return new Promise<{ done: boolean; value?: Uint8Array }>((resolve) => {
                resolveStuckRead = resolve
              })
            }),
            cancel: cancelSpy,
            releaseLock: releaseLockSpy,
          }
          return {
            ...makeImageResponse(new Uint8Array([9, 9, 9])),
            body: {
              getReader: () => reader,
              cancel: cancelSpy,
            } as unknown as ReadableStream<Uint8Array>,
          } as unknown as Response
        }
        return makeImageResponse(new Uint8Array([4, 5, 6]))
      })

      const loader = createSelfhostMediaDataUriLoader({
        origin: () => ORIGIN,
        isSelfhost: () => true,
        fetchFn: fetchFn as unknown as typeof globalThis.fetch,
        getCookie: () => "session=user-a",
        nativeHeader: NATIVE_HEADER,
        expoOrigin: EXPO_ORIGIN,
      })

      const firstLoad = loader.load(`${ORIGIN}/media/hung-stream`)
      await readStarted

      await vi.advanceTimersByTimeAsync(SELFHOST_MEDIA_TIMEOUT_MS)

      expect(await firstLoad).toBeNull()
      expect(cancelSpy).toHaveBeenCalledTimes(1)
      expect(releaseLockSpy).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
      expect(loader.getStats()).toEqual({ entries: 0, bytes: 0 })

      // Late chunk resolution must never populate the cache
      resolveStuckRead!({ done: false, value: new Uint8Array([9, 9, 9]) })
      await vi.advanceTimersByTimeAsync(0)
      expect(loader.getStats()).toEqual({ entries: 0, bytes: 0 })

      const retryLoad = await loader.load(`${ORIGIN}/media/hung-stream`)
      expect(retryLoad).toBe("data:image/png;base64,BAUG")
      expect(fetchFn).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it("times out a hung arrayBuffer body read, ignores late data, and allows retry", async () => {
    vi.useFakeTimers()
    try {
      let resolveStuckBuffer: ((buffer: ArrayBuffer) => void) | null = null
      let notifyBufferStarted: (() => void) | null = null
      const bufferStarted = new Promise<void>((resolve) => {
        notifyBufferStarted = resolve
      })
      let attempt = 0

      const fetchFn = vi.fn(async () => {
        attempt += 1
        if (attempt === 1) {
          return {
            ...makeImageResponse(new Uint8Array([9, 9, 9])),
            arrayBuffer: () => {
              notifyBufferStarted?.()
              return new Promise<ArrayBuffer>((resolve) => {
                resolveStuckBuffer = resolve
              })
            },
          } as unknown as Response
        }
        return makeImageResponse(new Uint8Array([4, 5, 6]))
      })

      const loader = createSelfhostMediaDataUriLoader({
        origin: () => ORIGIN,
        isSelfhost: () => true,
        fetchFn: fetchFn as unknown as typeof globalThis.fetch,
        getCookie: () => "session=user-a",
        nativeHeader: NATIVE_HEADER,
        expoOrigin: EXPO_ORIGIN,
      })

      const firstLoad = loader.load(`${ORIGIN}/media/hung-buffer`)
      await bufferStarted

      await vi.advanceTimersByTimeAsync(SELFHOST_MEDIA_TIMEOUT_MS)

      expect(await firstLoad).toBeNull()
      expect(vi.getTimerCount()).toBe(0)
      expect(loader.getStats()).toEqual({ entries: 0, bytes: 0 })

      resolveStuckBuffer!(new Uint8Array([9, 9, 9]).buffer)
      await vi.advanceTimersByTimeAsync(0)
      expect(loader.getStats()).toEqual({ entries: 0, bytes: 0 })

      const retryLoad = await loader.load(`${ORIGIN}/media/hung-buffer`)
      expect(retryLoad).toBe("data:image/png;base64,BAUG")
      expect(fetchFn).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it("aborts in-flight requests and clears cached entries on explicit clear()", async () => {
    let capturedSignal: AbortSignal | undefined
    let resolveFetch: ((response: Response) => void) | null = null
    let notifyFetchStarted: (() => void) | null = null
    const fetchStarted = new Promise<void>((resolve) => {
      notifyFetchStarted = resolve
    })

    let attempt = 0
    const fetchFn = vi.fn((_url: string, init?: RequestInit) => {
      attempt += 1
      if (attempt === 1) {
        return Promise.resolve(makeImageResponse(new Uint8Array([1, 1, 1])))
      }
      capturedSignal = init?.signal ?? undefined
      notifyFetchStarted?.()
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve
      })
    })

    const loader = createSelfhostMediaDataUriLoader({
      origin: () => ORIGIN,
      isSelfhost: () => true,
      fetchFn: fetchFn as unknown as typeof globalThis.fetch,
      getCookie: () => "session=user-a",
      nativeHeader: NATIVE_HEADER,
      expoOrigin: EXPO_ORIGIN,
    })

    expect(await loader.load(`${ORIGIN}/media/cached`)).toBe("data:image/png;base64,AQEB")
    expect(loader.getStats().entries).toBe(1)

    const pending = loader.load(`${ORIGIN}/media/in-flight`)
    await fetchStarted
    expect(capturedSignal?.aborted).toBe(false)

    loader.clear()

    expect(capturedSignal?.aborted).toBe(true)
    expect(await pending).toBeNull()
    expect(loader.getStats()).toEqual({ entries: 0, bytes: 0 })

    resolveFetch!(makeImageResponse(new Uint8Array([2, 2, 2])))
    await Promise.resolve()
    expect(loader.getStats()).toEqual({ entries: 0, bytes: 0 })
  })
})

describe("runWithSelfhostProtectedMediaFile", () => {
  it("writes a private temporary cache file and always cleans it up on success and failure", async () => {
    const written: { filename: string; base64: string }[] = []
    const deleted: string[] = []

    const fetchFn = vi.fn(async () =>
      makeImageResponse(new Uint8Array([7, 8, 9]), { contentType: "image/webp" }),
    )

    await runWithSelfhostProtectedMediaFile({
      url: `${ORIGIN}/media/pic.jpg`,
      origin: ORIGIN,
      isSelfhost: true,
      fetchFn: fetchFn as unknown as typeof globalThis.fetch,
      getCookie: () => "session=user-a",
      nativeHeader: NATIVE_HEADER,
      expoOrigin: EXPO_ORIGIN,
      writeTempFile: async (filename, base64) => {
        written.push({ filename, base64 })
        return `/private-cache/${filename}`
      },
      deleteTempFile: async (filePath) => {
        deleted.push(filePath)
      },
      action: async ({ filePath, mimeType, extension }) => {
        expect(filePath).toMatch(/^\/private-cache\/selfhost-media-pic-[^/]+\.webp$/)
        expect(mimeType).toBe("image/webp")
        expect(extension).toBe("webp")
      },
    })

    expect(written).toHaveLength(1)
    expect(deleted).toEqual([`/private-cache/${written[0]!.filename}`])

    // Must still delete the temporary cache file when the share/save action throws
    await expect(
      runWithSelfhostProtectedMediaFile({
        url: `${ORIGIN}/media/pic`,
        origin: ORIGIN,
        isSelfhost: true,
        fetchFn: fetchFn as unknown as typeof globalThis.fetch,
        getCookie: () => "session=user-a",
        nativeHeader: NATIVE_HEADER,
        expoOrigin: EXPO_ORIGIN,
        writeTempFile: async (filename) => `/private-cache/${filename}`,
        deleteTempFile: async (filePath) => {
          deleted.push(filePath)
        },
        action: async () => {
          throw new Error("Share sheet cancelled")
        },
      }),
    ).rejects.toThrow("Share sheet cancelled")

    expect(deleted).toHaveLength(2)
  })

  it("sanitizes temp filenames from media URLs", () => {
    expect(
      buildSelfhostTempMediaFilename(`${ORIGIN}/media/hello%20world!.png`, "webp", "abc123"),
    ).toBe("selfhost-media-hello_world-abc123.webp")
  })

  it("rejects with a timeout error when a save/share media fetch hangs", async () => {
    vi.useFakeTimers()
    try {
      let notifyFetchStarted: (() => void) | null = null
      const fetchStarted = new Promise<void>((resolve) => {
        notifyFetchStarted = resolve
      })
      const writeTempFile = vi.fn(async () => "/private-cache/should-not-write")
      const deleteTempFile = vi.fn(async () => {})
      const action = vi.fn(async () => {})

      const pending = runWithSelfhostProtectedMediaFile({
        url: `${ORIGIN}/media/hung-save`,
        origin: ORIGIN,
        isSelfhost: true,
        fetchFn: vi.fn(() => {
          notifyFetchStarted?.()
          return new Promise<Response>(() => {})
        }) as unknown as typeof globalThis.fetch,
        getCookie: () => "session=user-a",
        nativeHeader: NATIVE_HEADER,
        expoOrigin: EXPO_ORIGIN,
        writeTempFile,
        deleteTempFile,
        action,
      })
      const assertion = expect(pending).rejects.toThrow("Timed out fetching self-hosted media")

      await fetchStarted
      await vi.advanceTimersByTimeAsync(SELFHOST_MEDIA_TIMEOUT_MS)
      await assertion

      expect(writeTempFile).not.toHaveBeenCalled()
      expect(action).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
