import { fetch as nativeFetch } from "expo/fetch"

import { selfhostQAOrigin } from "./selfhost-config"

export { selfhostQAOrigin }
export const selfhostQAScheme = "folo-selfhost-qa"
export const selfhostQANativeHeader = "android-reader-v1"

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
