import { randomBytes, timingSafeEqual } from "node:crypto"
import { createReadStream, existsSync, mkdirSync, statSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { createServer } from "node:http"

import { extname, resolve, sep } from "pathe"

import type { TranslationRangeOptions } from "./ai.ts"
import { createAI, isAIProvider } from "./ai.ts"
import { androidUpdate, sendAndroidUpdate } from "./android-update.ts"
import type { Outline } from "./feeds.ts"
import { escapeXml, exportOpml, hash, parseOpml, Problem } from "./feeds.ts"
import type { GitHubReleaseInfo } from "./github-release.ts"
import { createGitHubReleaseChecker, isNativeReaderGitHubRelease } from "./github-release.ts"
import type { Query } from "./store.ts"
import { article, feedInfo, now, pool, Store, subscription } from "./store.ts"

const web = resolve(import.meta.dirname, "../apps/desktop/out/web")
const local = resolve(import.meta.dirname, "public")
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm",
}
function file(res: ServerResponse, root: string, path: string) {
  const full = resolve(root, `.${path}`)
  const type = mime[extname(full)]
  if (!type || !full.startsWith(root + sep) || !statSync(full, { throwIfNoEntry: false })?.isFile())
    throw new Problem(404, "Not found")
  res.setHeader("Content-Type", type)
  if (path.startsWith("/assets/"))
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable")
  createReadStream(full)
    .on("error", () => res.destroy())
    .pipe(res)
}
async function payload(req: IncomingMessage) {
  const parts: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 2 * 1024 * 1024) throw new Problem(413, "Request too large")
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}
const str = (v: unknown, n = 256) => (typeof v === "string" ? v.trim().slice(0, n) : "")
const ids = (a: unknown): string[] => (Array.isArray(a) ? a.map(String) : [])
const entryIdFrom = (
  body: Record<string, unknown>,
  query: Record<string, string>,
  allowBody: boolean,
) => {
  // Require a canonical positive integer string so missing or malformed IDs never silently match 0 rows.
  const raw =
    allowBody && Object.hasOwn(body, "entryId")
      ? body.entryId
      : allowBody && Object.hasOwn(body, "id")
        ? body.id
        : Object.hasOwn(query, "entryId")
          ? query.entryId
          : query.id
  if (typeof raw !== "string" || !/^[1-9]\d{0,18}$/.test(raw))
    throw new Problem(400, "Invalid entry ID")
  return raw
}
const outline = (r: Record<string, unknown>): Outline => ({
  url: str(r.url, 4097),
  title: str(r.title),
  category: str(r.category),
})
const blockedSettingsKeys = new Set(["__proto__", "constructor", "prototype"])
const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}
const mergeSettings = (payload: unknown, patch: Record<string, unknown>) => {
  const previous: unknown = typeof payload === "string" ? JSON.parse(payload) : {}
  const stored = isPlainObject(previous) ? previous : {}
  return Object.fromEntries(
    Object.entries({ ...stored, ...patch }).filter(([key]) => !blockedSettingsKeys.has(key)),
  )
}
const languages = {
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  en: "English",
  ja: "日本語",
  ko: "한국어",
  fr: "Français",
  de: "Deutsch",
  es: "Español",
  it: "Italiano",
  pt: "Português",
  ru: "Русский",
  ar: "العربية",
  th: "ไทย",
  vi: "Tiếng Việt",
  id: "Bahasa Indonesia",
}
const lifetime = 7 * 86400
type Config = {
  password: string
  email?: string
  nativeReader?: boolean
  androidUpdateDir?: string
  githubRelease?: (options?: { force?: boolean }) => Promise<GitHubReleaseInfo | null>
  origin?: string
  key?: string
  model?: string
  geminiKey?: string
  geminiModel?: string
  provider?: string
  send?: typeof fetch
}
export function createApp(store: Store, config: Config) {
  if (config.password.length < 12) throw new Error("Set FOLO_PASSWORD to at least 12 characters")
  const { db } = store
  const email = config.email || "reader@localhost.local"
  const origin = config.origin ? new URL(config.origin).origin : null
  const ai = createAI(store, {
    deepseek: { key: config.key, model: config.model },
    gemini: { key: config.geminiKey, model: config.geminiModel },
    defaultProvider: config.provider,
    send: config.send,
  })
  const readAISettings = () => {
    const row = db.prepare("SELECT payload FROM settings WHERE tab='local-ai'").get()
    const parsed = row ? (JSON.parse(String(row.payload)) as Record<string, unknown>) : {}
    return {
      summary: typeof parsed.summary === "string" ? parsed.summary : "",
      translation: typeof parsed.translation === "string" ? parsed.translation : "",
      provider: typeof parsed.provider === "string" ? parsed.provider : "",
    }
  }
  const activeProvider = () => ai.resolveProvider(readAISettings().provider)
  const sessions = new Map<string, number>()
  const nativeSessions = new Map<string, number>()
  const nativeRoutes = new Set([
    "POST /better-auth/sign-in/email",
    "GET /better-auth/get-session",
    "POST /better-auth/sign-out",
    "GET /status/configs",
    "GET /settings",
    "PATCH /settings/general",
    "PATCH /settings/appearance",
    "GET /actions",
    "GET /sync/state",
    "GET /subscriptions",
    "GET /feeds",
    "GET /entries",
    "POST /entries",
    "POST /entries/stream",
    "GET /entries/check-new",
    "GET /ai/summary",
    "POST /ai/translation",
    "GET /local/ai-languages",
    "GET /local/android-update",
    "GET /local/android-update.apk",
    "GET /local/update-info",
    "PATCH /local/ai-languages",
    "GET /reads",
    "GET /reads/total-count",
    "POST /reads",
    "DELETE /reads",
    "POST /reads/all",
    "GET /collections",
    "POST /collections",
    "DELETE /collections",
  ])
  const attempts = new Map<string, { start: number; count: number }>()
  const user = {
    id: "10001",
    name: "Local Reader",
    email,
    handle: "reader",
    emailVerified: true,
    role: "free",
    image: "/local/icon/0",
    createdAt: now(),
    updatedAt: now(),
  }
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || "/", "http://localhost")
    const path = url.pathname.replace(/\/$/, "") || "/"
    const params = Object.fromEntries(url.searchParams)
    const method = req.method
    const route = `${method} ${path}`
    const json = (value: unknown, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" })
      res.end(JSON.stringify(value))
    }
    const data = (value: unknown) => json({ code: 0, data: value })
    const ok = () => json({ code: 0, success: true })
    const redirect = (location: string) => {
      res.writeHead(303, { location })
      res.end()
    }
    res.setHeader("Cache-Control", "private, no-store")
    res.setHeader("Referrer-Policy", "no-referrer")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    )
    if (route === "GET /healthz")
      return json({ ok: existsSync(`${web}/index.html`) && Boolean(db.prepare("SELECT 1").get()) })
    const expected = origin || `http://${req.headers.host}`
    if (
      new URL(expected).host !== req.headers.host ||
      (req.headers.origin && req.headers.origin !== expected) ||
      (req.headers["sec-fetch-site"] === "cross-site" && method !== "GET")
    )
      throw new Problem(403, "Invalid origin")
    const native = req.headers["x-folo-native"] !== undefined
    if (native) {
      // This profile must never accept browser cookies or bypass the browser Origin check.
      if (
        req.headers["x-folo-native"] !== "android-reader-v1" ||
        !config.nativeReader ||
        !origin?.startsWith("https:") ||
        req.headers.origin ||
        req.headers.referer ||
        req.headers["sec-fetch-site"] ||
        !["folo-selfhost-qa://", "folo-selfhost-qa:///"].includes(
          String(req.headers["expo-origin"]),
        )
      ) {
        throw new Problem(403, "Native reader is not available for this request")
      }
      const nativeAllowed =
        nativeRoutes.has(route) ||
        (method === "GET" && (/^\/media\/[^/]+$/.test(path) || /^\/local\/icon\/\d+$/.test(path)))
      if (!nativeAllowed) throw new Problem(404, "Unsupported native reader route")
      res.setHeader("x-folo-native", "android-reader-v1")
    }
    if (
      !native &&
      method !== "GET" &&
      req.headers.origin !== expected &&
      req.headers["x-folo-client"] !== "local"
    )
      throw new Problem(403, "Origin required")
    if (method === "GET" && /^\/(?:assets|locales|vendor|fonts|icons)\//.test(path))
      return file(res, web, path)
    if (
      method === "GET" &&
      /^\/(?:favicon[^/]*|icon-[\w-]+\.png|manifest.webmanifest|icon.svg|apple-touch-icon[^/]*)$/.test(
        path,
      )
    )
      return file(res, web, path)
    if (["GET /local/app.css", "GET /local/app.js"].includes(route))
      return file(res, local, path.slice(6))
    const sessionStore = native ? nativeSessions : sessions
    const tokenPattern = native
      ? /(?:^|;\s*)folo-selfhost\.session_token=([a-f0-9]{64})(?:;|$)/
      : /(?:^|;\s*)ff_session=([a-f0-9]{64})(?:;|$)/
    const token = req.headers.cookie?.match(tokenPattern)?.[1] || ""
    const expiry = sessionStore.get(token) ?? 0
    const signedIn = expiry > Date.now()
    const cookie = (id: string) =>
      res.setHeader(
        "Set-Cookie",
        `${native ? "folo-selfhost.session_token" : "ff_session"}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${
          id ? lifetime : 0
        }${expected.startsWith("https:") ? "; Secure" : ""}`,
      )
    if (route === "GET /login") return signedIn ? redirect("/") : file(res, local, "/login.html")
    if (route === "POST /better-auth/sign-out") {
      sessionStore.delete(token)
      cookie("")
      if (!native) res.setHeader("Clear-Site-Data", '"cache", "storage"')
      return ok()
    }
    if (route === "POST /better-auth/sign-in/email") {
      const ip = req.socket.remoteAddress || "unknown"
      const nowMs = Date.now()
      for (const [k, v] of attempts) if (nowMs - v.start > 60000) attempts.delete(k)
      const a = attempts.get(ip) ?? { start: nowMs, count: 0 }
      if (a.count >= 8) throw new Problem(429, "Too many attempts")
      attempts.set(ip, { ...a, count: a.count + 1 })
      const parsed: unknown = JSON.parse((await payload(req)).toString())
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Problem(400, "Expected JSON object")
      const input = parsed as Record<string, unknown>
      // Reject non-string passwords explicitly so arrays, numbers, or objects cannot coerce into a match.
      if (
        typeof input.password !== "string" ||
        !timingSafeEqual(Buffer.from(hash(input.password)), Buffer.from(hash(config.password))) ||
        (input.email !== undefined && input.email !== email)
      )
        throw new Problem(401, "Invalid credentials")
      attempts.delete(ip)
      sessionStore.delete(token)
      for (const [k, v] of sessionStore) if (v <= nowMs) sessionStore.delete(k)
      const key = randomBytes(32).toString("hex")
      sessionStore.set(key, nowMs + lifetime * 1000)
      cookie(key)
      return json({ user, redirect: false })
    }
    const html = method === "GET" && req.headers.accept?.includes("text/html")
    if (!signedIn) return html ? redirect("/login") : json({ message: "Sign in required" }, 401)
    if (route === "GET /local/android-update" || route === "GET /local/android-update.apk") {
      if (!native) throw new Problem(404, "Not found")
      if (path.endsWith(".apk"))
        return sendAndroidUpdate(res, config.androidUpdateDir, params.sha256)
      return json({ release: await androidUpdate(config.androidUpdateDir) })
    }
    if (route === "GET /local/update-info") {
      const force = params.force === "1" || params.force === "true"
      const [android, rawGitHub] = await Promise.all([
        native ? androidUpdate(config.androidUpdateDir).catch(() => null) : Promise.resolve(null),
        config.githubRelease
          ? config.githubRelease({ force }).catch(() => null)
          : Promise.resolve(null),
      ])
      // Filter out non-reader GitHub releases for native Android clients (including older builds)
      // while keeping web and macOS responses unchanged.
      const github = native
        ? isNativeReaderGitHubRelease(rawGitHub)
          ? rawGitHub
          : null
        : rawGitHub
      return json({ android, github })
    }
    if (route === "GET /local/mobile.css" || route === "GET /local/mobile.js")
      return file(res, local, path.slice(6))
    if (route === "GET /manage") return file(res, local, "/manage.html")
    if (route === "GET /subscriptions/export") {
      res.writeHead(200, {
        "Content-Type": "application/xml",
        "Content-Disposition": 'attachment; filename="folo-free.opml"',
      })
      return res.end(exportOpml(store.feeds()))
    }
    if (method === "GET" && /^\/local\/icon\/\d+$/.test(path)) {
      const id = Number(path.split("/").pop())
      const title = id ? store.feed(id).title : "R"
      const color = ["#f57639", "#226cdc", "#288a75", "#8b5ab5", "#de505a", "#4b576e"][id % 6]
      res.setHeader("Content-Type", "image/svg+xml")
      return res.end(
        `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" rx="12" fill="${
          color
        }"/><text x="24" y="34" text-anchor="middle" font-family="sans-serif" font-size="28" font-weight="bold" fill="white">${escapeXml(
          [...title][0] || "F",
        )}</text></svg>`,
      )
    }
    if (method === "GET" && path.startsWith("/media/")) {
      const row = db.prepare("SELECT url FROM media WHERE key=?").get(path.slice(7))
      if (!row) throw new Problem(404, "Unknown image")
      const result = await store.fetchSource(String(row.url))
      if (!/^image\/(?:png|jpeg|webp|avif|gif)$/.test(result.type))
        throw new Problem(415, "Not a supported image")
      res.writeHead(200, { "Content-Type": result.type, "Cache-Control": "private, max-age=3600" })
      return res.end(result.bytes)
    }
    // Upstream sends narrow screens to the official app stores.
    if (
      route === "GET /mobile" ||
      (html && /Android|iPhone|iPod|Mobile/i.test(req.headers["user-agent"] || ""))
    )
      return file(res, local, "/mobile.html")
    if (html) return file(res, web, "/index.html")
    const raw = method === "GET" ? Buffer.alloc(0) : await payload(req)
    if (route === "POST /subscriptions/parse-opml")
      return data({
        subscriptions: parseOpml(raw.toString()).map((r) => ({ ...r, view: 0, userId: user.id })),
        remaining: 1000,
      })
    if (route === "POST /subscriptions/import") {
      const form = req.headers["content-type"]?.includes("multipart/form-data")
        ? await new Response(new Uint8Array(raw), {
            headers: { "content-type": req.headers["content-type"] },
          }).formData()
        : null
      const items = form?.get("items")
      const upload = form?.get("file")
      const rows: Outline[] = items
        ? JSON.parse(String(items)).map(outline)
        : parseOpml(upload instanceof Blob ? await upload.text() : raw.toString())
      if (rows.length > 1000) throw new Problem(400, "Too many feeds")
      const successfulItems: Outline[] = [],
        conflictItems: Outline[] = [],
        parsedErrorItems: Outline[] = []
      await pool(rows, async (row) => {
        try {
          await store.subscribe(row)
          successfulItems.push(row)
        } catch (e) {
          ;(e instanceof Problem && e.status === 409 ? conflictItems : parsedErrorItems).push(row)
        }
      })
      return data({ successfulItems, conflictItems, parsedErrorItems })
    }
    const parseTranslationRange = (
      body: Record<string, unknown>,
    ): TranslationRangeOptions | null => {
      if (body.start === undefined && body.count === undefined) return null
      const start = body.start === undefined ? 0 : body.start
      const count = body.count === undefined ? 6 : body.count
      const includeTitle = body.includeTitle
      if (
        typeof start !== "number" ||
        !Number.isInteger(start) ||
        start < 0 ||
        typeof count !== "number" ||
        !Number.isInteger(count) ||
        count < 1 ||
        count > 24 ||
        (includeTitle !== undefined && typeof includeTitle !== "boolean")
      ) {
        throw new Problem(400, "Invalid translation range")
      }
      return { start, count, ...(includeTitle !== undefined && { includeTitle }) }
    }
    const localImages = (html: string) => html.replaceAll('src="/media/', `src="${expected}/media/`)
    const b: Record<string, unknown> = raw.length ? JSON.parse(raw.toString()) : {}
    if (!b || typeof b !== "object" || Array.isArray(b))
      throw new Problem(400, "Expected JSON object")
    const id = str(b.entryId ?? b.id ?? params.id ?? params.entryId)
    if (native && (route === "GET /ai/summary" || route === "POST /ai/translation")) {
      const summary = route === "GET /ai/summary"
      const requested = summary ? (params.language ?? "zh-CN") : b.language
      const language = requested === "fr-FR" ? "fr" : requested
      if (
        !/^[1-9]\d*$/.test(id) ||
        typeof language !== "string" ||
        !Object.hasOwn(languages, language) ||
        !["content", "readabilityContent"].includes(params.target ?? "content")
      )
        throw new Problem(400, "Invalid reader AI request")
      if (!summary) {
        const range = parseTranslationRange(b)
        if (range) {
          const result = await ai.translateRange(id, language, range, activeProvider())
          return data({
            title: result.title,
            html: localImages(result.html),
            total: result.total,
            translatedCount: result.translatedCount,
            done: result.done,
            nextStart: result.nextStart,
            cached: result.cached,
          })
        }
      }
      // Both SDK targets use the stored article and the web reader's per-language cache.
      const result = await ai(id, summary ? "summary" : "translation", language, activeProvider())
      return data(
        "html" in result ? { title: result.title, html: localImages(result.html) } : result.text,
      )
    }
    if (path.startsWith("/entries/read-histories/"))
      return data({ users: {}, total: 0, entryReadHistories: null })
    if (method === "PATCH" && /^\/settings\/(?:general|appearance|integration|ai)$/.test(path)) {
      // Shallow-merge partial patches so clients writing a subset of keys preserve unknown fields.
      if (!raw.length || !isPlainObject(b)) throw new Problem(400, "Expected JSON object")
      if (Object.keys(b).some((key) => blockedSettingsKeys.has(key)))
        throw new Problem(400, "Invalid settings key")
      const tab = path.slice(10)
      store.transaction(() => {
        const row = db.prepare("SELECT payload FROM settings WHERE tab=?").get(tab)
        const merged = mergeSettings(row?.payload, b)
        db.prepare("INSERT OR REPLACE INTO settings VALUES(?,?,?)").run(
          tab,
          JSON.stringify(merged),
          now(),
        )
      })
      return ok()
    }
    switch (route) {
      case "GET /better-auth/get-session":
        return json({
          session: {
            id: "10002",
            userId: user.id,
            createdAt: user.createdAt,
            updatedAt: now(),
            expiresAt: new Date(expiry).toISOString(),
          },
          user,
          role: user.role,
        })
      case "GET /status/configs":
        return data({
          PAYMENT_ENABLED: false,
          PAYMENT_PLAN_LIST: [],
          AI_ENABLED: false,
          AI_SHORTCUTS: [],
        })
      case "GET /settings": {
        const settings: Record<string, unknown> = {},
          updated: Record<string, string> = {}
        for (const row of db.prepare("SELECT * FROM settings WHERE tab != 'local-ai'").all()) {
          settings[String(row.tab)] = JSON.parse(String(row.payload))
          updated[String(row.tab)] = String(row.updated)
        }
        return json({ settings, updated })
      }
      case "GET /actions":
        return data(null)
      case "GET /sync/state":
        throw new Problem(404, "Use full refresh")
      case "GET /local/state": {
        const active = ai.info(activeProvider())
        return data({
          feeds: store.feeds(),
          counts: store.counts(),
          model: active.model,
          configured: active.configured,
          provider: active.id,
          providers: ai.providers,
        })
      }
      case "POST /local/refresh":
        return data(await store.refresh(id ? [store.feed(id)] : undefined))
      case "GET /subscriptions":
        return data(store.feeds().map(subscription))
      case "GET /feeds": {
        const f = store.feed(id)
        return data({
          feed: feedInfo(f),
          entries: store.list({ feedId: id, limit: 3 }).map((a) => a.entries),
          subscription: subscription(f),
          readCount: 0,
          subscriptionCount: 1,
        })
      }
      case "GET /feeds/refresh": {
        if (!req.headers["x-client-id"]) throw new Problem(403, "Missing client")
        const f = store.feed(id)
        await store.subscribe(f, f)
        return ok()
      }
      case "POST /subscriptions": {
        const f = await store.subscribe(outline(b))
        return json({ code: 0, feed: feedInfo(f), list: null, unread: store.counts() })
      }
      case "PATCH /subscriptions":
      case "PATCH /subscriptions/batch": {
        store.transaction(() => {
          for (const key of b.feedId ? [String(b.feedId)] : ids(b.feedIds)) {
            const f = store.feed(key)
            db.prepare("UPDATE feeds SET title=?,category=? WHERE id=?").run(
              str(b.title) || f.title,
              b.category === undefined ? f.category : str(b.category),
              key,
            )
          }
        })
        return ok()
      }
      case "DELETE /subscriptions": {
        if (b.url) db.prepare("DELETE FROM feeds WHERE url=?").run(str(b.url, 4096))
        else
          for (const key of b.feedId ? [String(b.feedId)] : ids(b.feedIdList))
            db.prepare("DELETE FROM feeds WHERE id=?").run(key)
        return ok()
      }
      case "GET /entries": {
        const a = store.entry(id)
        return data(article({ ...a, content: localImages(a.content) }, store.feed(a.feed), true))
      }
      case "POST /entries":
        return data(store.list(b as Query))
      case "POST /entries/stream": {
        const rows = db
          .prepare(
            "SELECT CAST(id AS TEXT) id, content FROM articles WHERE id IN (SELECT value FROM json_each(?))",
          )
          .all(JSON.stringify(ids(b.ids).slice(0, 30).map(Number)))
        res.setHeader("Content-Type", "application/x-ndjson")
        return res.end(
          rows
            .map((x) => `${JSON.stringify({ ...x, content: localImages(String(x.content)) })}\n`)
            .join(""),
        )
      }
      case "GET /entries/check-new": {
        const latest = db
          .prepare("SELECT id,inserted FROM articles ORDER BY inserted DESC LIMIT 1")
          .get()
        return data({
          has_new: !!latest && Date.parse(String(latest.inserted)) > Number(params.insertedAfter),
          lastest_at: latest?.inserted,
          entry_id: latest && String(latest.id),
        })
      }
      case "GET /reads":
        return data(store.counts())
      case "GET /reads/total-count":
        return data({ count: Object.values(store.counts()).reduce((a, b) => a + b, 0) })
      case "POST /reads":
        store.transaction(() => {
          for (const key of ids(b.entryIds))
            db.prepare("UPDATE articles SET seen=1 WHERE id=?").run(key)
        })
        return ok()
      case "DELETE /reads":
        db.prepare("UPDATE articles SET seen=0 WHERE id=?").run(id)
        return ok()
      case "POST /reads/all":
        return data(store.markAll(b as Query))
      case "GET /collections": {
        const entryId = entryIdFrom(b, params, false)
        return data(!!store.entry(entryId).saved)
      }
      case "POST /collections":
      case "DELETE /collections": {
        const entryId = entryIdFrom(b, params, true)
        const result = db
          .prepare("UPDATE articles SET saved=? WHERE id=?")
          .run(method === "POST" ? now() : null, entryId)
        if (Number(result.changes) === 0) throw new Problem(404, "Unknown article")
        return ok()
      }
      case "GET /local/ai-languages":
      case "PATCH /local/ai-languages": {
        const stored = readAISettings()
        if (method === "PATCH") {
          const hasLanguage = b.action !== undefined || b.language !== undefined
          const hasProvider = b.provider !== undefined
          if (!hasLanguage && !hasProvider) throw new Problem(400, "Invalid AI preference")
          if (hasLanguage) {
            const { action, language } = b
            if (
              (action !== "summary" && action !== "translation") ||
              typeof language !== "string" ||
              (language !== "" && !Object.hasOwn(languages, language))
            )
              throw new Problem(400, "Invalid language preference")
            stored[action] = language
          }
          if (hasProvider) {
            if (typeof b.provider !== "string" || !isAIProvider(b.provider))
              throw new Problem(400, "Invalid AI provider")
            stored.provider = b.provider
          }
          db.prepare("INSERT OR REPLACE INTO settings VALUES(?,?,?)").run(
            "local-ai",
            JSON.stringify(stored),
            now(),
          )
        }
        return json({
          languages,
          preferences: { summary: stored.summary, translation: stored.translation },
          provider: ai.resolveProvider(stored.provider),
          providers: ai.providers,
        })
      }
      case "POST /local/ai": {
        const requested = b.provider === undefined ? undefined : str(b.provider)
        if (requested !== undefined && !isAIProvider(requested))
          throw new Problem(400, "Invalid AI provider")
        const action = str(b.action)
        if (action === "translation") {
          const range = parseTranslationRange(b)
          if (range) {
            const result = await ai.translateRange(
              id,
              str(b.language) || "zh-CN",
              range,
              requested ?? activeProvider(),
            )
            return json({ ...result, html: localImages(result.html) })
          }
        }
        const result = await ai(
          id,
          action,
          str(b.language) || "zh-CN",
          requested ?? activeProvider(),
        )
        return json("html" in result ? { ...result, html: localImages(result.html) } : result)
      }
      default:
        throw new Problem(404, "Unknown endpoint")
    }
  }
  return createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (res.headersSent) {
        res.destroy()
        return
      }
      const status = err instanceof Problem ? err.status : err instanceof SyntaxError ? 400 : 500
      res.writeHead(status, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          code: status,
          message: err instanceof Problem ? err.message : "Request failed",
        }),
      )
    })
  })
}

if (import.meta.main) {
  const env = process.env
  if (!existsSync(`${web}/index.html`)) throw new Error("Build the self-hosted web client first")
  const dir = resolve(env.DATA_DIR || resolve(import.meta.dirname, "data"))
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const store = new Store(`${dir}/reader.sqlite`)
  const app = createApp(store, {
    password: env.FOLO_PASSWORD || "",
    origin: env.FOLO_ORIGIN,
    email: env.FOLO_READER_EMAIL,
    nativeReader: env.FOLO_NATIVE_READER === "1",
    androidUpdateDir: env.FOLO_ANDROID_UPDATE_DIR,
    githubRelease:
      env.FOLO_UPDATE_CHECK === "0"
        ? undefined
        : createGitHubReleaseChecker(env.FOLO_UPDATE_REPO || "Jax-Rene/Folo-Free"),
    key: env.DEEPSEEK_API_KEY,
    model: env.DEEPSEEK_MODEL,
    geminiKey: env.GEMINI_API_KEY,
    geminiModel: env.GEMINI_MODEL,
    provider: env.AI_PROVIDER,
  })
  const minutes = Number(env.REFRESH_MINUTES || 30)
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 1440)
    throw new Error("REFRESH_MINUTES must be 5–1440")
  const timer = setInterval(
    () => void store.refresh().catch(() => console.error("Refresh failed")),
    minutes * 60000,
  )
  app.listen(Number(env.PORT || 8080), env.HOST || "127.0.0.1", () =>
    console.log("Folo Free is ready"),
  )
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
      clearInterval(timer)
      app.close(() => {
        store.db.close()
        process.exit(0)
      })
    })
}
