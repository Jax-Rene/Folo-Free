import { buildSelfhostImageHeaders } from "./image-source"

export const MAX_SELFHOST_MEDIA_BYTES = 8 * 1024 * 1024
export const MAX_SELFHOST_MEDIA_CACHE_ENTRIES = 24
export const MAX_SELFHOST_MEDIA_CACHE_BYTES = 16 * 1024 * 1024
// Keep below the injected WebView media bridge TTL (30s) so timed-out requests settle cleanly
export const SELFHOST_MEDIA_TIMEOUT_MS = 20_000

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

const ALLOWED_SELFHOST_IMAGE_TYPES: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/gif": "gif",
}

const normalizeCookie = (cookie: string | null | undefined): string =>
  typeof cookie === "string" ? cookie.trim() : ""

/**
 * Resolves and validates a URL against the configured self-hosted protected `/media/` endpoint.
 * Returns `null` for non-selfhost mode, other origins, non-`/media/` paths, or traversal segments.
 */
export const resolveSelfhostProtectedMediaUrl = (
  uri: string,
  selfhostOrigin: string | null,
  isSelfhost: boolean,
): string | null => {
  if (!isSelfhost || !selfhostOrigin) return null
  const trimmed = uri.trim()
  if (!trimmed || trimmed.startsWith("//")) return null

  let expectedOrigin: string
  try {
    expectedOrigin = new URL(selfhostOrigin).origin
  } catch {
    return null
  }

  let parsed: URL
  try {
    parsed = trimmed.startsWith("/") ? new URL(trimmed, expectedOrigin) : new URL(trimmed)
  } catch {
    return null
  }

  if (parsed.origin !== expectedOrigin || parsed.username || parsed.password) return null
  if (!parsed.pathname.startsWith("/media/") || parsed.pathname.length <= "/media/".length) {
    return null
  }

  // Reject encoded path traversal or path separators inside /media/ segments
  const segments = parsed.pathname.split("/").slice(1)
  for (const segment of segments) {
    try {
      const decoded = decodeURIComponent(segment)
      if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")) {
        return null
      }
    } catch {
      return null
    }
  }

  return parsed.toString()
}

export const parseAllowedSelfhostImageType = (
  contentTypeHeader: string | null,
): { mimeType: string; extension: string } | null => {
  if (!contentTypeHeader) return null
  const mimeType = contentTypeHeader.split(";")[0]?.trim().toLowerCase() || ""
  const extension = ALLOWED_SELFHOST_IMAGE_TYPES[mimeType]
  if (!Object.hasOwn(ALLOWED_SELFHOST_IMAGE_TYPES, mimeType) || !extension) return null
  return { mimeType, extension }
}

export const bytesToBase64 = (bytes: Uint8Array): string => {
  const chunks: string[] = []
  const chunkSize = 0x3000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, bytes.length)
    let out = ""
    for (let i = offset; i < end; i += 3) {
      const b0 = bytes[i]!
      const hasB1 = i + 1 < end
      const hasB2 = i + 2 < end
      const b1 = hasB1 ? bytes[i + 1]! : 0
      const b2 = hasB2 ? bytes[i + 2]! : 0
      out += BASE64_CHARS[b0 >> 2]
      out += BASE64_CHARS[((b0 & 3) << 4) | (b1 >> 4)]
      out += hasB1 ? BASE64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : "="
      out += hasB2 ? BASE64_CHARS[b2 & 63] : "="
    }
    chunks.push(out)
  }
  return chunks.join("")
}

export const buildSelfhostTempMediaFilename = (
  url: string,
  extension: string,
  uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
): string => {
  let rawSegment = "image"
  try {
    const parsed = new URL(url)
    const lastSegment = parsed.pathname.split("/").pop()
    if (lastSegment) {
      rawSegment = decodeURIComponent(lastSegment)
    }
  } catch {
    // Fall back to default stem when URL parsing fails
  }

  const withoutExt = rawSegment.replace(/\.[a-z0-9]{1,8}$/i, "")
  const safeStem =
    withoutExt
      .replace(/[^\w-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48) || "image"
  const safeSuffix = uniqueSuffix.replace(/[^\w-]+/g, "") || "tmp"
  return `selfhost-media-${safeStem}-${safeSuffix}.${extension}`
}

export type SelfhostProtectedMediaResult = {
  url: string
  base64: string
  mimeType: string
  extension: string
  byteLength: number
  dataUri: string
}

export type SelfhostMediaFailureReason =
  | "ineligible"
  | "unauthenticated"
  | "unauthorized"
  | "redirected"
  | "http_error"
  | "unsupported_type"
  | "too_large"
  | "empty"
  | "timeout"
  | "network_error"

export type SelfhostMediaFetchOutcome =
  | { ok: true; media: SelfhostProtectedMediaResult }
  | { ok: false; reason: SelfhostMediaFailureReason; status?: number }

export type SelfhostMediaCookieProvider = () =>
  string | null | undefined | Promise<string | null | undefined>

export type SelfhostMediaFetchOptions = {
  url: string
  origin: string | null
  isSelfhost: boolean
  fetchFn: typeof globalThis.fetch
  getCookie: SelfhostMediaCookieProvider
  nativeHeader: string
  expoOrigin: string
  maxBytes?: number
  timeoutMs?: number
  signal?: AbortSignal
}

class SelfhostMediaTimeoutError extends Error {
  constructor() {
    super("Timed out fetching self-hosted media")
    this.name = "SelfhostMediaTimeoutError"
  }
}

class SelfhostMediaAbortedError extends Error {
  constructor() {
    super("Aborted fetching self-hosted media")
    this.name = "SelfhostMediaAbortedError"
  }
}

type MediaDeadline = {
  readonly signal: AbortSignal
  isTimedOut: () => boolean
  isAborted: () => boolean
  race: <T>(promise: Promise<T>) => Promise<T>
  dispose: () => void
}

const createMediaDeadline = (timeoutMs: number, externalSignal?: AbortSignal): MediaDeadline => {
  const controller = new AbortController()
  let timedOut = false
  let aborted = false
  let settled = false
  let timer: ReturnType<typeof setTimeout> | null = null

  let rejectSettlement: ((error: Error) => void) | null = null
  const settlementPromise = new Promise<never>((_resolve, reject) => {
    rejectSettlement = reject
  })
  // Prevent unhandled rejection when no race is awaiting settlementPromise
  settlementPromise.catch(() => {})

  const settleWith = (error: Error, isTimeout: boolean) => {
    if (settled) return
    settled = true
    if (isTimeout) {
      timedOut = true
    } else {
      aborted = true
    }
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    controller.abort()
    rejectSettlement?.(error)
  }

  const onExternalAbort = () => {
    settleWith(new SelfhostMediaAbortedError(), false)
  }

  if (externalSignal?.aborted) {
    onExternalAbort()
  } else {
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true })
    timer = setTimeout(() => {
      settleWith(new SelfhostMediaTimeoutError(), true)
    }, timeoutMs)
  }

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    isAborted: () => aborted,
    race: <T>(promise: Promise<T>): Promise<T> => {
      // Suppress unhandled rejection on the losing promise if the deadline settles first
      promise.catch(() => {})
      if (timedOut) {
        return Promise.reject(new SelfhostMediaTimeoutError())
      }
      if (aborted) {
        return Promise.reject(new SelfhostMediaAbortedError())
      }
      return Promise.race([promise, settlementPromise])
    },
    dispose: () => {
      settled = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      externalSignal?.removeEventListener("abort", onExternalAbort)
    },
  }
}

const cancelResponseBody = (
  response: { body?: { cancel?: () => unknown } | null } | null | undefined,
) => {
  try {
    const body = response?.body
    if (body && typeof body.cancel === "function") {
      void Promise.resolve(body.cancel()).catch(() => {})
    }
  } catch {
    // Ignore body cancellation errors when the stream is already locked or closed
  }
}

const readResponseBytes = async (
  response: Response,
  maxBytes: number,
  deadline: MediaDeadline,
): Promise<
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: "empty" | "too_large" | "timeout" | "network_error" }
> => {
  const body = response.body
  if (body && typeof body.getReader === "function") {
    let reader: ReturnType<typeof body.getReader>
    try {
      reader = body.getReader()
    } catch {
      cancelResponseBody(response)
      return { ok: false, reason: "network_error" }
    }

    const cancelReader = () => {
      try {
        void Promise.resolve(reader.cancel()).catch(() => {})
      } catch {
        // Ignore stream cancellation errors
      }
    }

    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      while (true) {
        const readResult = await deadline.race(reader.read())
        if (deadline.isTimedOut()) {
          cancelReader()
          return { ok: false, reason: "timeout" }
        }
        if (deadline.isAborted()) {
          cancelReader()
          return { ok: false, reason: "network_error" }
        }
        if (readResult.done) break
        const value = readResult.value
        if (!value || value.byteLength === 0) continue

        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          cancelReader()
          return { ok: false, reason: "too_large" }
        }
        chunks.push(value)
      }
    } catch (error) {
      cancelReader()
      if (error instanceof SelfhostMediaTimeoutError || deadline.isTimedOut()) {
        return { ok: false, reason: "timeout" }
      }
      return { ok: false, reason: "network_error" }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // Ignore if lock was already released or stream is mid-cancel
      }
    }

    if (totalBytes === 0) {
      return { ok: false, reason: "empty" }
    }

    const firstChunk = chunks[0]
    if (chunks.length === 1 && firstChunk) {
      return { ok: true, bytes: firstChunk }
    }
    const combined = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
      combined.set(chunk, offset)
      offset += chunk.byteLength
    }
    return { ok: true, bytes: combined }
  }

  let buffer: ArrayBuffer
  try {
    buffer = await deadline.race(response.arrayBuffer())
  } catch (error) {
    cancelResponseBody(response)
    if (error instanceof SelfhostMediaTimeoutError || deadline.isTimedOut()) {
      return { ok: false, reason: "timeout" }
    }
    return { ok: false, reason: "network_error" }
  }

  if (deadline.isTimedOut()) {
    return { ok: false, reason: "timeout" }
  }
  if (deadline.isAborted()) {
    return { ok: false, reason: "network_error" }
  }
  if (buffer.byteLength === 0) {
    return { ok: false, reason: "empty" }
  }
  if (buffer.byteLength > maxBytes) {
    return { ok: false, reason: "too_large" }
  }

  return { ok: true, bytes: new Uint8Array(buffer) }
}

const readCookieSafely = async (getCookie: SelfhostMediaCookieProvider): Promise<string> => {
  try {
    return normalizeCookie(await getCookie())
  } catch {
    return ""
  }
}

export const fetchSelfhostProtectedMediaOutcome = async ({
  url,
  origin,
  isSelfhost,
  fetchFn,
  getCookie,
  nativeHeader,
  expoOrigin,
  maxBytes = MAX_SELFHOST_MEDIA_BYTES,
  timeoutMs = SELFHOST_MEDIA_TIMEOUT_MS,
  signal,
}: SelfhostMediaFetchOptions): Promise<SelfhostMediaFetchOutcome> => {
  const resolvedUrl = resolveSelfhostProtectedMediaUrl(url, origin, isSelfhost)
  if (!resolvedUrl || !origin) {
    return { ok: false, reason: "ineligible" }
  }

  const expectedOrigin = new URL(origin).origin
  const cookie = await readCookieSafely(getCookie)
  if (!cookie) {
    return { ok: false, reason: "unauthenticated" }
  }

  if (signal?.aborted) {
    return { ok: false, reason: "network_error" }
  }

  const headers = buildSelfhostImageHeaders({
    cookie,
    nativeHeader,
    expoOrigin,
  })

  const effectiveTimeoutMs =
    typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : SELFHOST_MEDIA_TIMEOUT_MS
  const deadline = createMediaDeadline(effectiveTimeoutMs, signal)

  try {
    let response: Response
    try {
      const fetchPromise = Promise.resolve(
        fetchFn(resolvedUrl, {
          headers,
          credentials: "omit",
          redirect: "error",
          signal: deadline.signal,
        }),
      )
      // Dispose the body if fetchFn ignores abort and resolves after the deadline
      void fetchPromise.then(
        (lateResponse) => {
          if (deadline.isTimedOut() || deadline.isAborted()) {
            cancelResponseBody(lateResponse)
          }
        },
        () => {},
      )
      response = await deadline.race(fetchPromise)
    } catch (error) {
      if (error instanceof SelfhostMediaTimeoutError || deadline.isTimedOut()) {
        return { ok: false, reason: "timeout" }
      }
      return { ok: false, reason: "network_error" }
    }

    if (deadline.isTimedOut()) {
      cancelResponseBody(response)
      return { ok: false, reason: "timeout" }
    }
    if (deadline.isAborted()) {
      cancelResponseBody(response)
      return { ok: false, reason: "network_error" }
    }

    // Defense in depth: never accept redirects or cross-origin final URLs
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      cancelResponseBody(response)
      return { ok: false, reason: "redirected", status: response.status }
    }
    if (response.url) {
      try {
        if (new URL(response.url).origin !== expectedOrigin) {
          cancelResponseBody(response)
          return { ok: false, reason: "redirected", status: response.status }
        }
      } catch {
        cancelResponseBody(response)
        return { ok: false, reason: "redirected", status: response.status }
      }
    }

    if (response.status === 401 || response.status === 403) {
      cancelResponseBody(response)
      return { ok: false, reason: "unauthorized", status: response.status }
    }
    if (!response.ok) {
      cancelResponseBody(response)
      return { ok: false, reason: "http_error", status: response.status }
    }

    const parsedType = parseAllowedSelfhostImageType(response.headers.get("content-type"))
    if (!parsedType) {
      cancelResponseBody(response)
      return { ok: false, reason: "unsupported_type" }
    }

    const contentLengthHeader = response.headers.get("content-length")
    if (contentLengthHeader) {
      const declaredLength = Number(contentLengthHeader)
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        cancelResponseBody(response)
        return { ok: false, reason: "too_large" }
      }
    }

    const bodyResult = await readResponseBytes(response, maxBytes, deadline)
    if (!bodyResult.ok) {
      return bodyResult
    }

    if (deadline.isTimedOut()) {
      return { ok: false, reason: "timeout" }
    }
    if (deadline.isAborted()) {
      return { ok: false, reason: "network_error" }
    }

    const base64 = bytesToBase64(bodyResult.bytes)
    return {
      ok: true,
      media: {
        url: resolvedUrl,
        base64,
        mimeType: parsedType.mimeType,
        extension: parsedType.extension,
        byteLength: bodyResult.bytes.byteLength,
        dataUri: `data:${parsedType.mimeType};base64,${base64}`,
      },
    }
  } finally {
    deadline.dispose()
  }
}

const formatMediaFailureMessage = (
  outcome: Extract<SelfhostMediaFetchOutcome, { ok: false }>,
): string => {
  switch (outcome.reason) {
    case "unauthenticated":
    case "unauthorized": {
      return "Authentication required to access self-hosted media"
    }
    case "redirected": {
      return "Redirects are not allowed for self-hosted media"
    }
    case "unsupported_type": {
      return "Unsupported self-hosted media format"
    }
    case "too_large": {
      return "Self-hosted media exceeds the maximum allowed size"
    }
    case "empty": {
      return "Self-hosted media response was empty"
    }
    case "http_error": {
      return `Failed to fetch self-hosted media (${outcome.status ?? "unknown"})`
    }
    case "ineligible": {
      return "Invalid self-hosted media URL"
    }
    case "timeout": {
      return "Timed out fetching self-hosted media"
    }
    case "network_error": {
      return "Failed to fetch self-hosted media"
    }
  }
}

export const runWithSelfhostProtectedMediaFile = async <T>({
  writeTempFile,
  deleteTempFile,
  action,
  ...fetchOptions
}: SelfhostMediaFetchOptions & {
  writeTempFile: (filename: string, base64: string) => Promise<string>
  deleteTempFile: (filePath: string) => Promise<void>
  action: (file: { filePath: string; mimeType: string; extension: string }) => Promise<T>
}): Promise<T> => {
  const outcome = await fetchSelfhostProtectedMediaOutcome(fetchOptions)
  if (!outcome.ok) {
    throw new Error(formatMediaFailureMessage(outcome))
  }

  const filename = buildSelfhostTempMediaFilename(outcome.media.url, outcome.media.extension)
  const filePath = await writeTempFile(filename, outcome.media.base64)
  try {
    return await action({
      filePath,
      mimeType: outcome.media.mimeType,
      extension: outcome.media.extension,
    })
  } finally {
    await deleteTempFile(filePath)
  }
}

export type SelfhostMediaLoaderOptions = {
  origin: () => string | null
  isSelfhost: () => boolean
  fetchFn: typeof globalThis.fetch
  getCookie: SelfhostMediaCookieProvider
  nativeHeader: string
  expoOrigin: string
  maxEntryBytes?: number
  maxCacheBytes?: number
  maxCacheEntries?: number
  timeoutMs?: number
}

export type SelfhostMediaDataUriLoader = {
  load: (url: string) => Promise<string | null>
  clear: () => void
  getStats: () => { entries: number; bytes: number }
}

/**
 * Creates a session-scoped, byte-bounded LRU loader for self-hosted `/media/` data URIs.
 * Any logout, cookie/account switch, or 401/403 immediately clears cached and in-flight state.
 */
export const createSelfhostMediaDataUriLoader = (
  options: SelfhostMediaLoaderOptions,
): SelfhostMediaDataUriLoader => {
  const maxEntryBytes = options.maxEntryBytes ?? MAX_SELFHOST_MEDIA_BYTES
  const maxCacheBytes = options.maxCacheBytes ?? MAX_SELFHOST_MEDIA_CACHE_BYTES
  const maxCacheEntries = options.maxCacheEntries ?? MAX_SELFHOST_MEDIA_CACHE_ENTRIES
  const timeoutMs = options.timeoutMs ?? SELFHOST_MEDIA_TIMEOUT_MS

  let activeScope: string | null = null
  let scopeGeneration = 0
  let totalCachedBytes = 0
  let scopeController = new AbortController()
  const cache = new Map<string, { dataUri: string; bytes: number }>()
  const inFlight = new Map<string, Promise<string | null>>()

  const resetCache = (nextScope: string | null) => {
    cache.clear()
    inFlight.clear()
    totalCachedBytes = 0
    scopeGeneration += 1
    activeScope = nextScope
    const previousController = scopeController
    scopeController = new AbortController()
    previousController.abort()
  }

  const syncScope = (cookie: string): boolean => {
    if (!cookie) {
      if (activeScope !== null || cache.size > 0 || inFlight.size > 0) {
        resetCache(null)
      }
      return false
    }
    if (activeScope !== cookie) {
      resetCache(cookie)
    }
    return true
  }

  const setCached = (url: string, dataUri: string) => {
    const entryBytes = dataUri.length
    if (entryBytes > maxCacheBytes || maxCacheEntries <= 0) return

    const existing = cache.get(url)
    if (existing) {
      totalCachedBytes -= existing.bytes
      cache.delete(url)
    }

    while (
      cache.size > 0 &&
      (cache.size >= maxCacheEntries || totalCachedBytes + entryBytes > maxCacheBytes)
    ) {
      const oldest = cache.entries().next().value
      if (!oldest) break
      cache.delete(oldest[0])
      totalCachedBytes -= oldest[1].bytes
    }

    cache.set(url, { dataUri, bytes: entryBytes })
    totalCachedBytes += entryBytes
  }

  const load = async (url: string): Promise<string | null> => {
    const currentOrigin = options.origin()
    const currentIsSelfhost = options.isSelfhost()
    const resolvedUrl = resolveSelfhostProtectedMediaUrl(url, currentOrigin, currentIsSelfhost)
    if (!resolvedUrl) return null

    const cookie = await readCookieSafely(options.getCookie)
    if (!syncScope(cookie)) return null

    const cached = cache.get(resolvedUrl)
    if (cached) {
      // Refresh LRU recency on hit
      cache.delete(resolvedUrl)
      cache.set(resolvedUrl, cached)
      return cached.dataUri
    }

    const existing = inFlight.get(resolvedUrl)
    if (existing) return existing

    const generation = scopeGeneration
    const scopeSignal = scopeController.signal
    const task = (async (): Promise<string | null> => {
      const outcome = await fetchSelfhostProtectedMediaOutcome({
        url: resolvedUrl,
        origin: currentOrigin,
        isSelfhost: currentIsSelfhost,
        fetchFn: options.fetchFn,
        getCookie: () => cookie,
        nativeHeader: options.nativeHeader,
        expoOrigin: options.expoOrigin,
        maxBytes: maxEntryBytes,
        timeoutMs,
        signal: scopeSignal,
      })

      if (!outcome.ok) {
        if (outcome.reason === "unauthorized" && scopeGeneration === generation) {
          resetCache(null)
        }
        return null
      }

      // Re-check session scope after the async fetch in case logout or account switch occurred
      const latestCookie = await readCookieSafely(options.getCookie)
      if (!syncScope(latestCookie) || scopeGeneration !== generation) {
        return null
      }

      setCached(resolvedUrl, outcome.media.dataUri)
      return outcome.media.dataUri
    })()

    inFlight.set(resolvedUrl, task)
    try {
      return await task
    } finally {
      if (inFlight.get(resolvedUrl) === task) inFlight.delete(resolvedUrl)
    }
  }

  return {
    load,
    clear: () => resetCache(null),
    getStats: () => ({ entries: cache.size, bytes: totalCachedBytes }),
  }
}
