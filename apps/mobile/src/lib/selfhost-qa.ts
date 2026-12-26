import { fetch as nativeFetch } from "expo/fetch"

import { selfhostQAOrigin } from "./selfhost-config"
import { parseQAOrigin } from "./selfhost-origin"

export { selfhostQAOrigin }
export const selfhostQAScheme = "folo-selfhost-qa"
export const selfhostQANativeHeader = "android-reader-v1"

export type QAOriginProbeError = "invalid" | "incompatible" | "network"

export type QAOriginProbeResult =
  { ok: true; origin: string } | { ok: false; error: QAOriginProbeError }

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
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    })
    await response.text()
    if (
      response.status === 401 &&
      response.headers.get("x-folo-native") === selfhostQANativeHeader
    ) {
      return { ok: true, origin }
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
