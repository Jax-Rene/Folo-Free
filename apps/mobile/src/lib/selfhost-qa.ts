import { fetch as nativeFetch } from "expo/fetch"

import { selfhostQAOrigin } from "./selfhost-config"
import { parseQAOrigin } from "./selfhost-origin"

export { selfhostQAOrigin }
export const selfhostQAScheme = "folo-selfhost-qa"
export const selfhostQANativeHeader = "android-reader-v1"

export type QAOriginProbeError = "invalid" | "incompatible" | "unavailable" | "network"

export type QAOriginProbeResult =
  { ok: true; origin: string } | { ok: false; error: QAOriginProbeError }

const disposeResponseBody = (response: { body?: { cancel?: () => unknown } | null }) => {
  try {
    const body = response.body
    if (body && typeof body.cancel === "function") {
      void Promise.resolve(body.cancel()).catch(() => {})
    }
  } catch {
    // Ignore body cancellation errors; compatibility depends only on status and headers.
  }
}

const isExpectedOriginUrl = (url: string | undefined, origin: string) => {
  if (!url) return true
  try {
    return new URL(url).origin === origin
  } catch {
    return false
  }
}

// Check compatibility before storing the address or asking for credentials.
export async function checkQAOrigin(input: string): Promise<QAOriginProbeResult> {
  const origin = parseQAOrigin(input)
  if (!origin) return { ok: false, error: "invalid" }
  try {
    const response = await nativeFetch(`${origin}/better-auth/get-session`, {
      headers: {
        "x-folo-native": selfhostQANativeHeader,
        "expo-origin": `${selfhostQAScheme}://`,
      },
      credentials: "omit",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    })
    const isSameOriginUnredirected =
      !response.redirected && isExpectedOriginUrl(response.url, origin)
    const isCompatible =
      response.status === 401 &&
      isSameOriginUnredirected &&
      response.headers.get("x-folo-native") === selfhostQANativeHeader
    const isTemporarilyUnavailable =
      isSameOriginUnredirected &&
      (response.status === 429 || (response.status >= 500 && response.status < 600))
    disposeResponseBody(response)
    if (isCompatible) {
      return { ok: true, origin }
    }
    if (isTemporarilyUnavailable) {
      return { ok: false, error: "unavailable" }
    }
    return { ok: false, error: "incompatible" }
  } catch {
    return { ok: false, error: "network" }
  }
}

export async function probeQAOrigin(input: string) {
  return (await checkQAOrigin(input)).ok
}

// Keep both the login credentials and the session cookie on the pinned HTTPS endpoint.
export const selfhostQAFetch: typeof globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" || input instanceof URL ? String(input) : input.url
  if (!selfhostQAOrigin || new URL(url).origin !== selfhostQAOrigin) {
    throw new Error("Self-hosted QA only connects to its configured origin")
  }
  const headers = new Headers(init?.headers)
  headers.set("x-folo-native", selfhostQANativeHeader)
  headers.set("expo-origin", `${selfhostQAScheme}://`)
  return nativeFetch(input, {
    ...init,
    headers,
    credentials: "omit",
    redirect: "error",
  }) as unknown as Response
}
