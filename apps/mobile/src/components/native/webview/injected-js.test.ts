import { runInNewContext, Script } from "node:vm"

import { describe, expect, it, vi } from "vitest"

import { getImageProxyUrl } from "../../../lib/img-proxy"
import { atStart, createSelfhostMediaBridge, imageProxyFallback, readerBridge } from "./injected-js"

type FakeElement = {
  tagName: string
  getAttribute: (name: string) => string | null
  setAttribute: (name: string, value: string) => void
}

const createElement = (tagName: string, src?: string): FakeElement => {
  const attributes = new Map<string, string>()
  if (src !== undefined) attributes.set("src", src)
  return {
    tagName,
    getAttribute: (name) => attributes.get(name) ?? null,
    setAttribute: (name, value) => {
      attributes.set(name, value)
    },
  }
}

const installFallback = () => {
  const listeners: { listener: (event: { target: unknown }) => void; capture: unknown }[] = []
  runInNewContext(imageProxyFallback, {
    window: {
      addEventListener: (
        type: string,
        listener: (event: { target: unknown }) => void,
        capture?: unknown,
      ) => {
        if (type === "error") listeners.push({ listener, capture })
      },
    },
  })

  expect(listeners).toHaveLength(1)
  const [{ listener, capture }] = listeners as [(typeof listeners)[number]]
  return {
    capture,
    fail: (element: FakeElement) => {
      listener({ target: element })
      return element.getAttribute("src")
    },
  }
}

it("keeps the QA renderer handshake without a third-party image fallback", () => {
  const postMessage = vi.fn()
  const handlers = new Map<string, () => void>()
  const register = (name: string, fn: () => void) => handlers.set(name, fn)
  runInNewContext(readerBridge, {
    window: { addEventListener: register },
    document: { addEventListener: register },
    ReactNativeWebView: { postMessage },
  })
  handlers.get("DOMContentLoaded")?.()
  handlers.get("load")?.()
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "ready" }))
  expect(handlers.has("error")).toBe(false)
})

describe("imageProxyFallback", () => {
  it("is part of the Android document start script", () => {
    expect(atStart).toContain(imageProxyFallback)
    expect(() => new Script(atStart)).not.toThrow()
  })

  it("listens in the capture phase because resource errors do not bubble", () => {
    expect(installFallback().capture).toBe(true)
  })

  it("retries a failed image through the image proxy", () => {
    const { fail } = installFallback()
    const url = "https://cdnfile.sspai.com/2025/01/01/a.png?imageView2/2/w/1120&q=90#hash"

    expect(fail(createElement("IMG", url))).toBe(getImageProxyUrl({ url }))
    expect(fail(createElement("IMG", "https://wx1.sinaimg.cn/large/a.jpg"))).toBe(
      `https://img.folo.is?url=${encodeURIComponent("https://wx1.sinaimg.cn/large/a.jpg")}&width=&height=`,
    )
  })

  it("normalizes http and protocol-relative sources", () => {
    const { fail } = installFallback()

    expect(fail(createElement("IMG", "http://example.com/a.png"))).toBe(
      getImageProxyUrl({ url: "http://example.com/a.png" }),
    )
    expect(fail(createElement("IMG", " //example.com/a.png "))).toBe(
      getImageProxyUrl({ url: "https://example.com/a.png" }),
    )
  })

  it("does not retry a failed proxy request", () => {
    const { fail } = installFallback()
    const image = createElement("IMG", "https://example.com/a.png")

    const proxied = fail(image)
    expect(proxied).toBe(getImageProxyUrl({ url: "https://example.com/a.png" }))
    expect(fail(image)).toBe(proxied)
  })

  it("retries again when the element is reused for another image", () => {
    const { fail } = installFallback()
    const image = createElement("IMG", "https://example.com/a.png")

    fail(image)
    fail(image)
    image.setAttribute("src", "https://example.com/b.png")

    expect(fail(image)).toBe(getImageProxyUrl({ url: "https://example.com/b.png" }))
  })

  it("ignores non-image targets and sources the proxy cannot fetch", () => {
    const { fail } = installFallback()

    expect(fail(createElement("SCRIPT", "https://example.com/a.js"))).toBe(
      "https://example.com/a.js",
    )
    expect(fail(createElement("IMG"))).toBeNull()
    expect(fail(createElement("IMG", "data:image/png;base64,AAAA"))).toBe(
      "data:image/png;base64,AAAA",
    )
    expect(fail(createElement("IMG", "/relative/a.png"))).toBe("/relative/a.png")
    expect(fail(createElement("IMG", "file:///android_asset/a.png"))).toBe(
      "file:///android_asset/a.png",
    )
  })
})

describe("createSelfhostMediaBridge", () => {
  it("intercepts same-origin /media/ images and resolves them with data URIs", () => {
    const origin = "https://reader.example.org"
    const mediaUrl = `${origin}/media/abc123`
    const externalUrl = "https://cdn.example.net/photo.png"
    const postMessage = vi.fn()

    const makeImg = (src: string) => {
      const attrs = new Map<string, string>([
        ["src", src],
        ["crossorigin", "anonymous"],
      ])
      const dataset: Record<string, string> = {}
      const listeners = new Map<string, () => void>()
      return {
        tagName: "IMG",
        dataset,
        getAttribute: (name: string) => attrs.get(name) ?? null,
        setAttribute: (name: string, value: string) => {
          attrs.set(name, value)
        },
        removeAttribute: (name: string) => {
          attrs.delete(name)
        },
        addEventListener: (name: string, fn: () => void) => {
          listeners.set(name, fn)
        },
        triggerLoad: () => listeners.get("load")?.(),
      }
    }

    const mediaImg = makeImg(mediaUrl)
    const externalImg = makeImg(externalUrl)
    const images = [mediaImg, externalImg]
    const setContentHeight = vi.fn()

    const windowObj: Record<string, unknown> = {
      addEventListener: vi.fn(),
      webkit: { messageHandlers: { message: { postMessage } } },
      bridge: { setContentHeight },
    }
    const documentObj = {
      readyState: "complete",
      documentElement: { scrollHeight: 420 },
      querySelector: () => ({ scrollHeight: 420 }),
      querySelectorAll: (selector: string) =>
        selector === "img[data-selfhost-media-src]"
          ? images.filter((img) => Boolean(img.dataset.selfhostMediaSrc))
          : images,
      addEventListener: vi.fn(),
    }

    const script = createSelfhostMediaBridge(origin)
    expect(() => new Script(script)).not.toThrow()
    runInNewContext(script, {
      window: windowObj,
      document: documentObj,
    })

    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({ type: "loadSelfhostMedia", payload: { url: mediaUrl } }),
    )
    expect(mediaImg.getAttribute("crossorigin")).toBeNull()
    expect(mediaImg.getAttribute("src")).toBeNull()
    expect(externalImg.getAttribute("src")).toBe(externalUrl)

    const resolve = windowObj.__FO_RESOLVE_SELFHOST_MEDIA__ as (
      url: string,
      dataUri: string | null,
    ) => void
    const dataUri = "data:image/png;base64,AAAA"
    resolve(mediaUrl, dataUri)

    expect(mediaImg.getAttribute("src")).toBe(dataUri)
    mediaImg.triggerLoad()
    expect(setContentHeight).toHaveBeenCalledWith(420)
  })
})
