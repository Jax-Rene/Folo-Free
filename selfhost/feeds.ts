import { createHash } from "node:crypto"
import { lookup } from "node:dns/promises"
import http from "node:http"
import https from "node:https"
import { isIP } from "node:net"

import ipaddr from "ipaddr.js"
import Parser from "rss-parser"
import sanitize from "sanitize-html"
import { SaxesParser } from "saxes"

export class Problem extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
export const hash = (value: string) => createHash("sha256").update(value).digest("hex")
export const escapeXml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
export function validAddress(ip: string) {
  if (ipaddr.process(ip).range() !== "unicast" || ip === "168.63.129.16")
    throw new Problem(400, "Only public Internet addresses are allowed")
}
export function publicUrl(input: string) {
  const url = URL.parse(input)
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    input.length > 4096
  )
    throw new Problem(400, "Expected a public HTTP(S) URL on its standard port")
  const host = url.hostname.replace(/^\[|\]$/g, "")
  if (isIP(host)) validAddress(host)
  if (/(?:^|\.)(?:localhost|local|internal)\.?$/i.test(host))
    throw new Problem(400, "Local addresses are not allowed")
  url.hash = ""
  return url.href
}
export async function download(
  input: string,
  redirects = 4,
  signal = AbortSignal.timeout(16000),
): Promise<{ bytes: Buffer; type: string; url: string }> {
  const url = new URL(publicUrl(input))
  const host = url.hostname.replace(/^\[|\]$/g, "")
  const headers = { "User-Agent": "Folo-Free/0.1 (RSS reader)", "Accept-Encoding": "identity" }
  // An explicitly trusted forward proxy can resolve an operator-specified set of HTTPS hosts.
  // The default transport resolves, checks and pins every address itself.
  const proxyHosts = process.env.FOLO_PROXY_HOSTS?.split(",").map((s) => s.trim()) ?? []
  if (
    url.protocol === "https:" &&
    process.env.NODE_USE_ENV_PROXY === "1" &&
    process.env.HTTPS_PROXY &&
    proxyHosts.includes(host)
  ) {
    const response = await fetch(url, { headers, signal, redirect: "manual" })
    const next = response.headers.get("location")
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel()
      if (response.status >= 300 && response.status < 400 && redirects > 0 && next)
        return download(new URL(next, url).href, redirects - 1, signal)
      throw new Problem(502, `Source returned HTTP ${response.status}`)
    }
    return {
      bytes: await limited(response.body),
      type: response.headers.get("content-type")?.split(";")[0] ?? "",
      url: url.href,
    }
  }
  const addresses = await lookup(host, { all: true, order: "ipv4first" })
  for (const addr of addresses) validAddress(addr.address)
  const { address, family } = addresses[0]
  // Pin the checked address for this connection. Keep the original Host and TLS server name.
  const get = url.protocol === "https:" ? https.get : http.get
  const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
    get(
      url,
      {
        agent: false,
        signal,
        family,
        lookup: (_name, _options, done) => done(null, address, family),
        headers,
      },
      resolve,
    ).on("error", reject)
  })
  const code = response.statusCode ?? 500
  if (code >= 300 && code < 400 && redirects > 0 && response.headers.location) {
    response.destroy()
    return download(new URL(response.headers.location, url).href, redirects - 1, signal)
  }
  if (code !== 200) {
    response.destroy()
    throw new Problem(502, `Source returned HTTP ${code}`)
  }
  return {
    bytes: await limited(response),
    type: response.headers["content-type"]?.split(";")[0] ?? "",
    url: url.href,
  }
}
async function limited(stream: AsyncIterable<Uint8Array>) {
  const parts: Uint8Array[] = []
  let total = 0
  for await (const chunk of stream) {
    total += chunk.length
    if (total > 6 * 1024 * 1024) throw new Problem(413, "Source exceeds 6 MiB")
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}

function xml(s: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(s)) throw new Problem(400, "Unsupported XML declaration")
  return s
}
function link(value: unknown, base: string) {
  if (typeof value !== "string" || !value) return ""
  try {
    return publicUrl(new URL(value, base).href)
  } catch {
    return ""
  }
}
export const plain = (html: string) =>
  sanitize(html, { allowedTags: [], allowedAttributes: {}, textFilter: (t) => `${t} ` })
    .replace(/\s+/g, " ")
    .trim()
export async function parseFeed(source: string, base: string) {
  const feed = await new Parser().parseString(xml(source)).catch(() => {
    throw new Problem(422, "Cannot parse feed as RSS or Atom")
  })
  const site = link(feed.link, base) || base
  const images = new Map<string, string>()
  const items = feed.items.slice(0, 300).map((item) => {
    const url = link(item.link, site)
    const raw = String(
      item["content:encoded"] || item.content || item.summary || item.contentSnippet || "",
    )
    const content = sanitize(raw.slice(0, 300000), {
      allowedTags: [...sanitize.defaults.allowedTags, "img", "figure", "figcaption"],
      allowedAttributes: { a: ["href", "rel", "target"], img: ["src", "alt", "loading"] },
      allowedSchemes: ["https", "http"],
      allowProtocolRelative: false,
      transformTags: {
        a: (_tag, attrs) => ({
          tagName: "a",
          attribs: {
            href: link(attrs.href, url || site),
            rel: "noreferrer noopener",
            target: "_blank",
          },
        }),
        img: (_tag, attrs): sanitize.Tag => {
          const src = link(attrs.src, url || site)
          if (!src) return { tagName: "span", attribs: {} }
          const key = hash(src)
          images.set(key, src)
          return {
            tagName: "img",
            attribs: { src: `/media/${key}`, alt: attrs.alt || "", loading: "lazy" },
          }
        },
      },
    })
    const description = plain(content).slice(0, 300)
    const title = plain(String(item.title || description.slice(0, 90) || url || "Untitled")).slice(
      0,
      512,
    )
    const published = Date.parse(item.isoDate || item.pubDate || "")
    return {
      guid: String(item.guid || item.id || url || hash(title + description)),
      title,
      url,
      content,
      description,
      author: String(item.creator || item.author || "").slice(0, 120),
      published: Number.isFinite(published) ? new Date(published).toISOString() : null,
    }
  })
  return { title: plain(String(feed.title || new URL(base).hostname)), site, items, images }
}

export type Outline = { url: string; title: string; category: string }
export function parseOpml(input: string) {
  const rows: Outline[] = []
  const stack: string[] = []
  let root = false
  const sax = new SaxesParser()
  sax.on("opentag", ({ name, attributes: a }) => {
    if (name === "opml") root = true
    if (name !== "outline") return
    const title = (a.text || a.title || "").slice(0, 256)
    const url = a.xmlUrl || a.xmlurl
    if (url) rows.push({ url, title, category: stack.filter(Boolean).at(-1) || "" })
    stack.push(title)
  })
  sax.on("closetag", (tag) => {
    if (tag.name === "outline") stack.pop()
  })
  try {
    sax.write(xml(input)).close()
  } catch {
    throw new Problem(400, "Invalid OPML")
  }
  if (!root || !rows.length || rows.length > 1000)
    throw new Problem(400, "Expected OPML with 1–1000 feeds")
  return rows
}
export function exportOpml(rows: Outline[]) {
  const groups = Map.groupBy(rows, (row) => row.category)
  let body = ""
  for (const [name, items] of groups) {
    const list = items
      .map(
        (item) =>
          `<outline type="rss" text="${escapeXml(item.title)}" xmlUrl="${escapeXml(item.url)}"/>`,
      )
      .join("\n")
    body += name ? `<outline text="${escapeXml(name)}">${list}</outline>` : list
  }
  return `<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>Folo Free</title></head><body>${
    body
  }</body></opml>`
}
