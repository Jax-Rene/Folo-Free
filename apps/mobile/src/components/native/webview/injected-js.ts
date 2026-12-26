import { getImageProxyUrl } from "../../../lib/img-proxy"

// Survives `encodeURIComponent` unchanged, so it can be located in the generated proxy URL
const IMAGE_URL_PLACEHOLDER = "__FO_IMAGE_URL__"
const [imageProxyUrlPrefix = "", imageProxyUrlSuffix = ""] = getImageProxyUrl({
  url: IMAGE_URL_PLACEHOLDER,
}).split(IMAGE_URL_PLACEHOLDER)

/**
 * The Android entry WebView renders from `file:///android_asset`, so its image requests carry no
 * `Referer`. Hotlink-protected CDNs (e.g. sinaimg.cn, cdnfile.sspai.com) reject such requests, and
 * some image hosts are unreachable from the device network, while the entry list loads the same
 * images through the image proxy. When a content image fails to load, retry it once through that
 * proxy. A failed proxy request is never retried, so this cannot loop.
 */
export const imageProxyFallback = `
;(() => {
  const proxyPrefix = ${JSON.stringify(imageProxyUrlPrefix)}
  const proxySuffix = ${JSON.stringify(imageProxyUrlSuffix)}

  window.addEventListener(
    "error",
    (event) => {
      const image = event.target
      if (!image || image.tagName !== "IMG") return

      const src = (image.getAttribute("src") || "").trim()
      if (!src || src.startsWith(proxyPrefix)) return

      const url = src.startsWith("//") ? "https:" + src : src
      const scheme = url.slice(0, 8).toLowerCase()
      if (!scheme.startsWith("http://") && !scheme.startsWith("https://")) return

      image.setAttribute("src", proxyPrefix + encodeURIComponent(url) + proxySuffix)
    },
    // Resource load errors do not bubble, so they can only be observed in the capture phase
    true,
  )
})()
`

// Ported from apps/mobile/native/ios/Modules/SharedWebView/Injected/at_start.js

const RNMessageHandlers = `
if(!window.webkit) {
  window.webkit = {
    messageHandlers: {
      message: ReactNativeWebView
    },
  }
}
`

export const readerBridge = `
;(() => {
  ${RNMessageHandlers}
  window.__RN__ = true

  function send(data) {
    window.webkit.messageHandlers.message.postMessage?.(JSON.stringify(data))
  }

  window.bridge = {
    measure: () => {
      send({
        type: "measure",
      })
    },
    setContentHeight: (height) => {
      send({
        type: "setContentHeight",
        payload: height,
      })
    },
    adjustScroll: (deltaY) => {
      send({
        type: "adjustScroll",
        payload: deltaY,
      })
    },
    previewImage: (data) => {
      send({
        type: "previewImage",
        payload: {
          imageUrls: data.imageUrls,
          index: data.index || 0,
        },
      })
    },
    seekAudio: (time) => {
      send({
        type: "audio:seekTo",
        payload: {
          time,
        },
      })
    },
  }

  // Signal readiness once DOM is interactive/loaded (guard to send once)
  if (!window.__FO_WEBVIEW_READY__) {
    let sent = false
    const sendReady = () => {
      if (sent) return
      sent = true
      window.__FO_WEBVIEW_READY__ = true
      try {
        send({ type: "ready" })
      } catch {
        /* empty */
      }
    }
    document.addEventListener("DOMContentLoaded", sendReady)
    window.addEventListener("load", sendReady)
  }
})()
`

export const atStart = readerBridge + imageProxyFallback

/**
 * Loads authenticated self-hosted `/media/` images through React Native's native session client
 * because the Android article WebView runs from `file:///android_asset` without shared cookies or
 * custom request headers.
 */
export const createSelfhostMediaBridge = (origin: string) => `
;(() => {
  const mediaPrefix = ${JSON.stringify(`${origin.replace(/\/+$/, "")}/media/`)}
  const allowedDataUriPattern = /^data:image\\/(?:png|jpeg|webp|avif|gif);base64,/i
  const maxPendingUrls = 64
  const pendingTtlMs = 30000
  const pending = new Map()

  const requestHeight = () => {
    const root = document.querySelector("#root")
    const nextHeight = root?.scrollHeight || document.documentElement.scrollHeight
    if (nextHeight > 0 && window.bridge?.setContentHeight) {
      window.bridge.setContentHeight(nextHeight)
    }
  }

  const clearPendingState = (img) => {
    if (img.dataset && "selfhostMediaSrc" in img.dataset) {
      delete img.dataset.selfhostMediaSrc
    }
    img.removeAttribute?.("data-selfhost-media-src")
  }

  const prunePending = (now) => {
    for (const [key, startedAt] of pending) {
      if (now - startedAt >= pendingTtlMs) {
        pending.delete(key)
      }
    }
    while (pending.size >= maxPendingUrls) {
      const oldest = pending.keys().next().value
      if (oldest === undefined) break
      pending.delete(oldest)
    }
  }

  const processImage = (img) => {
    if (!img || img.tagName !== "IMG") return
    const rawSrc = img.getAttribute("src")
    if (rawSrc === null) return
    const src = rawSrc.trim()
    if (!src || !src.startsWith(mediaPrefix)) {
      // Clear any stale pending marker when an element is reused for a normal or empty source
      clearPendingState(img)
      return
    }

    img.removeAttribute("crossorigin")
    img.dataset.selfhostMediaSrc = src
    img.removeAttribute("src")

    const now = Date.now()
    const startedAt = pending.get(src)
    if (startedAt !== undefined) {
      if (now - startedAt < pendingTtlMs) return
      pending.delete(src)
    }

    const messageHandler = window.webkit?.messageHandlers?.message
    if (!messageHandler || typeof messageHandler.postMessage !== "function") return

    prunePending(now)
    pending.set(src, now)
    try {
      messageHandler.postMessage(
        JSON.stringify({ type: "loadSelfhostMedia", payload: { url: src } }),
      )
    } catch {
      pending.delete(src)
    }
  }

  const scan = (root) => {
    if (!root) return
    if (root.tagName === "IMG") {
      processImage(root)
      return
    }
    if (typeof root.querySelectorAll === "function") {
      root.querySelectorAll("img").forEach(processImage)
    }
  }

  window.__FO_RESOLVE_SELFHOST_MEDIA__ = (url, dataUri) => {
    pending.delete(url)
    const isValidDataUri = typeof dataUri === "string" && allowedDataUriPattern.test(dataUri)
    document.querySelectorAll("img[data-selfhost-media-src]").forEach((img) => {
      if (img.dataset?.selfhostMediaSrc !== url) return
      const currentSrc = (img.getAttribute("src") || "").trim()
      // Only update elements still waiting for this exact media URL
      if (currentSrc && currentSrc !== url) {
        clearPendingState(img)
        return
      }
      clearPendingState(img)
      if (!isValidDataUri) return
      img.addEventListener("load", requestHeight, { once: true })
      img.setAttribute("src", dataUri)
    })
  }

  const startObserver = () => {
    scan(document)
    const target = document.documentElement || document.body
    if (!target || typeof MutationObserver === "undefined") return
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === "attributes") {
          processImage(mutation.target)
        } else {
          mutation.addedNodes.forEach(scan)
        }
      }
    })
    observer.observe(target, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src"],
    })
  }

  window.addEventListener("error", (event) => processImage(event.target), true)
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startObserver, { once: true })
  } else {
    startObserver()
  }
})()
`

export const atEnd = `
;(() => {
  const root = document.querySelector("#root")
  let ticking = false
  let lastHeight = 0
  const handleHeight = () => {
    if (ticking) return
    ticking = true
    setTimeout(() => {
      try {
        const nextHeight = root?.scrollHeight || document.documentElement.scrollHeight
        if (nextHeight > 0 && Math.abs(nextHeight - lastHeight) >= 1) {
          lastHeight = nextHeight
          window.webkit.messageHandlers.message.postMessage(
            JSON.stringify({
              type: "setContentHeight",
              payload: nextHeight,
            }),
          )
        }
      } finally {
        ticking = false
      }
    }, 16)
  }
  window.addEventListener("load", handleHeight)
  const observer = new ResizeObserver(handleHeight)

  setTimeout(() => {
    handleHeight()
  }, 1000)
  observer.observe(root)

  // Fallback: ensure readiness is signaled at end if not yet sent
  if (!window.__FO_WEBVIEW_READY__) {
    try {
      window.__FO_WEBVIEW_READY__ = true
      window.webkit.messageHandlers.message.postMessage(JSON.stringify({ type: "ready" }))
    } catch {
      /* empty */
    }
  }
})()
`
