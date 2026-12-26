import { useTypeScriptHappyCallback } from "@follow/hooks"
import { jotaiStore } from "@follow/utils"
import { atom } from "jotai"
import type * as React from "react"
import type { RefObject } from "react"
import { useCallback, useRef } from "react"
import type { ViewProps } from "react-native"
import { runOnJS, runOnUI } from "react-native-reanimated"
import type { WebViewNavigation, WebViewProps } from "react-native-webview"
import WebView from "react-native-webview"

import { getCookie } from "@/src/lib/auth"
import { openLink } from "@/src/lib/native"
import { isSelfhostQA, selfhostQAOrigin } from "@/src/lib/selfhost-config"
import { selfhostQAFetch } from "@/src/lib/selfhost-qa"

import { useLightboxControls } from "../../ui/lightbox/lightboxState"
import { htmlUrl } from "./constants"
import { atEnd, atStart, createSelfhostMediaBridge, readerBridge } from "./injected-js"

const MAX_SELFHOST_MEDIA_CACHE = 30
const MAX_SELFHOST_MEDIA_BYTES = 8 * 1024 * 1024
const selfhostMediaCache = new Map<string, string>()
const selfhostMediaInFlight = new Map<string, Promise<string | null>>()
const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

const bytesToBase64 = (bytes: Uint8Array): string => {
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

const fetchSelfhostMediaDataUri = async (url: string): Promise<string | null> => {
  if (!isSelfhostQA || !selfhostQAOrigin) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.origin !== selfhostQAOrigin || !parsed.pathname.startsWith("/media/")) return null

  const cached = selfhostMediaCache.get(url)
  if (cached) return cached

  const existing = selfhostMediaInFlight.get(url)
  if (existing) return existing

  const task = (async () => {
    try {
      const cookie = await getCookie()
      const response = await selfhostQAFetch(url, {
        headers: cookie ? { cookie } : undefined,
      })
      if (!response.ok) return null
      const contentType = (response.headers.get("content-type") || "").split(";")[0]?.trim() || ""
      if (!/^image\/(?:png|jpeg|webp|avif|gif)$/i.test(contentType)) return null
      const buffer = await response.arrayBuffer()
      if (buffer.byteLength === 0 || buffer.byteLength > MAX_SELFHOST_MEDIA_BYTES) return null
      const dataUri = `data:${contentType};base64,${bytesToBase64(new Uint8Array(buffer))}`
      if (selfhostMediaCache.size >= MAX_SELFHOST_MEDIA_CACHE) {
        const oldest = selfhostMediaCache.keys().next().value
        if (oldest) selfhostMediaCache.delete(oldest)
      }
      selfhostMediaCache.set(url, dataUri)
      return dataUri
    } catch {
      return null
    } finally {
      selfhostMediaInFlight.delete(url)
    }
  })()

  selfhostMediaInFlight.set(url, task)
  return task
}

type WebViewRef = WebView<WebViewProps>

const webviewAtom = atom<WebViewRef | null>(null)

const setWebview = (webview: WebViewRef | null) => {
  jotaiStore.set(webviewAtom, webview)
}

export const injectJavaScript = (js: string) => {
  const webview = jotaiStore.get(webviewAtom)
  if (!webview) {
    console.warn("WebView not ready, injecting JavaScript failed")
    return
  }
  return webview.injectJavaScript(js)
}

export const NativeWebView: React.ComponentType<
  ViewProps & {
    onContentHeightChange?: (e: { nativeEvent: { height: number } }) => void
    onScrollDelta?: (e: { deltaY: number }) => void
    onSeekAudio?: (e: { time: number }) => void
    onRendererReady?: () => void
    url?: string
  }
> = ({ onContentHeightChange, onScrollDelta, onSeekAudio, onRendererReady }) => {
  const readyRef = useRef(false)
  const notifyReady = useCallback(
    (url: string) => {
      if (url !== htmlUrl || readyRef.current) return
      readyRef.current = true
      onRendererReady?.()
    },
    [onRendererReady],
  )
  const webViewRef = useRef<WebViewRef | null>(null)
  const { onNavigationStateChange } = useWebViewNavigation({ webViewRef })
  const { openLightbox } = useLightboxControls()

  return (
    <WebView<WebViewProps>
      ref={(webview) => {
        webViewRef.current = webview
        setWebview(webview)
      }}
      style={styles.webview}
      containerStyle={styles.webviewContainer}
      source={{ uri: htmlUrl }}
      // Open chrome://inspect/#devices, or Development menu on Safari to debug the WebView.
      // https://github.com/react-native-webview/react-native-webview/blob/master/docs/Debugging.md#debugging-webview-contents
      webviewDebuggingEnabled={__DEV__}
      sharedCookiesEnabled={!isSelfhostQA}
      originWhitelist={["*"]}
      allowUniversalAccessFromFileURLs
      // startInLoadingState
      allowsBackForwardNavigationGestures
      allowsFullscreenVideo
      injectedJavaScriptBeforeContentLoaded={
        isSelfhostQA
          ? selfhostQAOrigin
            ? readerBridge + createSelfhostMediaBridge(selfhostQAOrigin)
            : readerBridge
          : atStart
      }
      // setSupportMultipleWindows={false}
      onOpenWindow={(e) => {
        const { targetUrl } = e.nativeEvent
        if (targetUrl) {
          openLink(targetUrl)
        }
      }}
      onNavigationStateChange={onNavigationStateChange}
      onLoadStart={() => {
        readyRef.current = false
      }}
      onLoadEnd={({ nativeEvent }) => {
        if (nativeEvent.url !== htmlUrl) return
        webViewRef.current?.injectJavaScript(atEnd)
        notifyReady(nativeEvent.url)
      }}
      onMessage={useTypeScriptHappyCallback(
        (e) => {
          const message = e.nativeEvent.data
          const parsed = JSON.parse(message)
          switch (parsed.type) {
            case "ready": {
              notifyReady(e.nativeEvent.url)
              return
            }
            case "setContentHeight": {
              onContentHeightChange?.({
                nativeEvent: { height: parsed.payload },
              })
              return
            }
            case "adjustScroll": {
              if (typeof parsed.payload === "number" && Number.isFinite(parsed.payload)) {
                onScrollDelta?.({ deltaY: parsed.payload })
              }
              return
            }
            case "previewImage": {
              const { imageUrls, index } = parsed.payload
              runOnUI(() => {
                "worklet"
                // const rect = measureHandle(aviHandle)
                runOnJS(openLightbox)({
                  images: (imageUrls as string[]).map((url: string) => ({
                    uri: url,
                    dimensions: null,
                    thumbUri: url,
                    thumbDimensions: null,
                    thumbRect: null,
                    type: "image",
                  })),
                  index,
                })
              })()
              return
            }
            case "loadSelfhostMedia": {
              const mediaUrl = parsed.payload?.url
              if (typeof mediaUrl !== "string") return
              void fetchSelfhostMediaDataUri(mediaUrl).then((dataUri) => {
                webViewRef.current?.injectJavaScript(
                  `window.__FO_RESOLVE_SELFHOST_MEDIA__?.(${JSON.stringify(mediaUrl)}, ${JSON.stringify(dataUri)}); true;`,
                )
              })
              return
            }
            case "audio:seekTo": {
              const { time } = parsed.payload
              if (typeof time !== "number") {
                console.warn("Failed to seek audio! Invalid time", time)
                return
              }
              onSeekAudio?.({ time })
              break
            }
            // No default
          }
        },
        [notifyReady, onContentHeightChange, onScrollDelta, onSeekAudio, openLightbox],
      )}
    />
  )
}

const useWebViewNavigation = ({ webViewRef }: { webViewRef: RefObject<WebViewRef | null> }) => {
  const onNavigationStateChange = useCallback(
    (newNavState: WebViewNavigation) => {
      const { url: urlStr } = newNavState
      let url = null
      try {
        url = new URL(urlStr)
      } catch (error) {
        console.warn("Invalid URL", urlStr, error)
        return
      }
      if (!url) return
      if (url.protocol === "file:") return
      // if (allowHosts.has(url.host)) return
      webViewRef.current?.stopLoading()
      // const formattedUrl = transformVideoUrl({ url: urlStr })
      if (urlStr) {
        openLink(urlStr)
        return
      }
      openLink(urlStr)
    },
    [webViewRef],
  )

  return { onNavigationStateChange }
}

const styles = {
  // https://github.com/react-native-webview/react-native-webview/issues/318#issuecomment-503979211
  webview: { backgroundColor: "transparent" },
  webviewContainer: { width: "100%", backgroundColor: "transparent" },
} as const
