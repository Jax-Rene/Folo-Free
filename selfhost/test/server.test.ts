import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import type { TestContext } from "node:test"
import { test } from "node:test"

import { join } from "pathe"

import { createAI } from "../ai.ts"
import { segmentArticle, translateBlocks } from "../bilingual.ts"
import { exportOpml, parseFeed, parseOpml, publicUrl, validAddress } from "../feeds.ts"
import { createApp } from "../server.ts"
import { Store } from "../store.ts"

const password = "test-only-password"
const rss = (text = "First") =>
  `<rss version="2.0"><channel><title>Example</title><link>https://www.example.org</link><item><guid>one</guid><title>${text}</title><description><![CDATA[<p>Some content</p><script>alert(1)</script><img src="/a.jpg" onerror="x">]]></description><pubDate>Wed, 02 Dec 2026 12:00:00 GMT</pubDate></item><item><guid>two</guid><title>Second</title><pubDate>Tue, 01 Dec 2026 12:00:00 GMT</pubDate></item></channel></rss>`
const atom =
  '<feed xmlns="http://www.w3.org/2005/Atom"><title>News</title><entry><id>42</id><title>Item</title><content>News article</content><updated>2025-05-01T00:00:00Z</updated></entry></feed>'
const feed = { url: "https://www.example.org/news", title: "Example & Co", category: "A & B" }
const source = async (url: string) => ({
  url,
  type: "text/xml",
  bytes: Buffer.from(url.endsWith("atom") ? atom : rss()),
})
async function start(t: TestContext, file = ":memory:", secret = password) {
  const store = new Store(file, source)
  const app = createApp(store, { password: secret })
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r))
  const addr = app.address()
  assert(addr && typeof addr === "object")
  const origin = `http://127.0.0.1:${addr.port}`
  t.after(() => {
    app.closeAllConnections()
    app.close()
    store.db.close()
  })
  let cookie = ""
  const call = (
    path: string,
    method = "GET",
    b?: unknown,
    from = origin,
    headers: Record<string, string> = {},
  ) =>
    fetch(origin + path, {
      method,
      headers: { cookie, origin: from, ...headers },
      body: typeof b === "string" ? b : JSON.stringify(b),
      redirect: "manual",
    })
  const login = async () => {
    const res = await call("/better-auth/sign-in/email", "POST", { password: secret })
    assert.equal(res.status, 200)
    const header = res.headers.get("set-cookie")!
    assert.match(header, /HttpOnly; SameSite=Lax/)
    cookie = header.split(";")[0]
  }
  return { store, call, login }
}
test("denies anonymous access, mismatched origins and invalid credentials, revokes cookies on logout", async (t) => {
  const { call, login } = await start(t)
  for (const path of [
    "/subscriptions",
    "/reads",
    "/entries?id=2",
    "/subscriptions/export",
    "/local/state",
    "/media/x",
  ])
    assert.equal((await call(path)).status, 401)
  assert.equal(
    (await call("/better-auth/sign-in/email", "POST", { password: "incorrect" })).status,
    401,
  )
  await login()
  assert.equal(
    (await call("/subscriptions", "POST", feed, "https://untrusted.example")).status,
    403,
  )
  assert.equal((await call("/better-auth/get-session")).status, 200)
  assert.equal((await call("/better-auth/sign-out", "POST")).status, 200)
  assert.equal((await call("/entries", "POST", {})).status, 401)
})
test("rejects short passwords and throttles sign-in attempts", async (t) => {
  const { store, call } = await start(t)
  assert.throws(() => createApp(store, { password: "short" }))
  for (let i = 0; i < 8; i++)
    assert.equal((await call("/better-auth/sign-in/email", "POST", {})).status, 401)
  assert.equal((await call("/better-auth/sign-in/email", "POST", {})).status, 429)
})
test("rejects private, reserved and non-HTTP feed targets", () => {
  for (const url of [
    "file:///etc/hosts",
    "http://127.1",
    "https://[::1]",
    "http://[::ffff:10.0.0.1]",
    "http://169.254.169.254",
    "https://192.168.4.2",
    "https://example.org:8443",
    "https://user:pw@example.org",
    "http://localhost.",
  ])
    assert.throws(() => publicUrl(url), url)
  assert.throws(() => validAddress("172.16.1.1"))
  assert.equal(publicUrl(`${feed.url}#x`), feed.url)
})
test("RSS and Atom parse, active markup and unsafe XML are rejected", async () => {
  const parsed = await parseFeed(rss(), feed.url)
  assert.equal(parsed.items.length, 2)
  assert.doesNotMatch(parsed.items[0].content, /script|onerror|alert/)
  assert.match(parsed.items[0].content, /\/media\//)
  assert.equal([...parsed.images.values()][0], "https://www.example.org/a.jpg")
  assert.equal((await parseFeed(atom, feed.url)).items[0].title, "Item")
  const prefixed = `<?xml version="1.0"?>\n<!DOCTYPE html>${atom}`
  assert.equal((await parseFeed(prefixed, feed.url)).items[0].title, "Item")
  await assert.rejects(
    parseFeed(`<!DOCTYPE html SYSTEM "https://example.org/test">${atom}`, feed.url),
  )
  await assert.rejects(parseFeed(`<!DOCTYPE html [<!ENTITY text "example">]>${atom}`, feed.url))
  await assert.rejects(parseFeed(`<!DOCTYPE foo>${rss()}`, feed.url))
  await assert.rejects(parseFeed("<html></html>", feed.url))
})
test("OPML preserves categories and escaping, deduplicates and reports partial failures", async (t) => {
  const { call, login } = await start(t)
  await login()
  const xml = exportOpml([
    feed,
    feed,
    { ...feed, url: `${feed.url}/atom` },
    { ...feed, url: "http://localhost" },
  ])
  assert.deepEqual(parseOpml(xml)[0], feed)
  assert.throws(() => parseOpml("<!DOCTYPE foo><opml/>"))
  const result = (await (await call("/subscriptions/import", "POST", xml)).json()).data
  assert.deepEqual(
    [result.successfulItems.length, result.conflictItems.length, result.parsedErrorItems.length],
    [2, 1, 1],
  )
  const exported = await (await call("/subscriptions/export")).text()
  assert.equal(parseOpml(exported).length, 2)
  assert.equal(parseOpml(exported)[0].category, feed.category)
})
test("real file database preserves subscriptions, reads, stars and settings after reopening", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ff-test-"))
  const path = join(dir, "test.sqlite")
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { store, call, login } = await start(t, path)
  await login()
  assert.equal((await call("/subscriptions", "POST", feed)).status, 200)
  assert.equal((await call("/subscriptions", "POST", feed)).status, 409)
  const first = store.list({ limit: 1 })[0].entries
  const id = first.id
  assert.equal(store.list({ publishedAfter: first.publishedAt }).length, 1)
  await call("/reads", "POST", { entryIds: [id] })
  await call("/collections", "POST", { entryId: id })
  await call("/settings/general", "PATCH", { language: "zh-CN" })
  await call("/local/refresh", "POST", {})
  const fresh = await start(t, path)
  await fresh.login()
  assert.equal(fresh.store.feeds().length, 1)
  assert.equal(fresh.store.list({ read: false }).length, 1)
  assert.equal(fresh.store.list({ isCollection: true })[0].entries.id, id)
  assert.equal((await (await fresh.call("/settings")).json()).settings.general.language, "zh-CN")
  assert.match(
    await (await fresh.call("/entries/stream", "POST", { ids: [id] })).text(),
    /Some content/,
  )
  await fresh.call("/reads", "DELETE", { entryId: id })
  assert.equal(fresh.store.list({ read: false }).length, 2)
  await fresh.call("/collections", "DELETE", { entryId: id })
  assert.equal(fresh.store.list({ isCollection: true }).length, 0)
  await fresh.call("/reads/all", "POST", { feedId: String(store.feeds()[0].id) })
  assert.equal(fresh.store.list({ read: false }).length, 0)
  await fresh.call("/subscriptions", "DELETE", { feedId: String(store.feeds()[0].id) })
  assert.equal(fresh.store.list({}).length, 0)
})
test("a failed refresh keeps articles, a successful retry clears the error", async (t) => {
  const { store } = await start(t)
  await store.subscribe(feed)
  store.fetchSource = async () => {
    throw new Error("offline")
  }
  assert.equal((await store.refresh()).failed.length, 1)
  assert.equal(store.list({}).length, 2)
  store.fetchSource = source
  await store.refresh()
  assert.equal(store.feeds()[0].error, null)
})
test("DeepSeek requests use server credentials and deduplicate by entry version, model, language and operation", async (t) => {
  const { store } = await start(t)
  await store.subscribe(feed)
  const id = store.list({})[0].entries.id
  let n = 0
  const send: typeof fetch = async (url, options) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions")
    assert.equal(new Headers(options?.headers).get("authorization"), "Bearer test-key")
    assert.match(String(options?.body), /Some content/)
    n++
    const req = JSON.parse(String(options?.body))
    const content = req.response_format ? req.messages[1].content : "test-result"
    return Response.json({ choices: [{ message: { content } }] })
  }
  const run = createAI(store, "test-key", "deepseek-flash", send)
  await Promise.all([run(id, "summary"), run(id, "summary")])
  assert.equal(n, 1)
  assert.equal((await run(id, "summary")).cached, true)
  await run(id, "translation")
  await run(id, "summary", "ja")
  await createAI(store, "test-key", "other", send)(id, "summary")
  store.fetchSource = async (url) => ({ url, type: "text/xml", bytes: Buffer.from(rss("Updated")) })
  await store.refresh()
  await run(id, "summary")
  assert.equal(n, 5)
})
test("missing key and provider failures never return a fake result or cache a failure", async (t) => {
  const { store, login, call } = await start(t)
  await login()
  await store.subscribe(feed)
  const id = store.list({})[0].entries.id
  assert.equal((await call("/local/ai", "POST", { id, action: "summary" })).status, 503)
  await assert.rejects(
    createAI(
      store,
      "test-key",
      "model",
      async () => new Response("", { status: 429 }),
    )(id, "summary"),
  )
  assert.equal(store.db.prepare("SELECT count(*) n FROM ai").get()?.n, 0)
})
test("a timestamp-only cursor does not drop articles published simultaneously", async (t) => {
  const { store } = await start(t)
  await store.subscribe(feed)
  await store.subscribe({ ...feed, url: `${feed.url}/mirror` })
  const page = store.list({ limit: 1 })
  assert.equal(page.length, 2)
  const rest = store.list({ publishedAfter: page[1].entries.publishedAt })
  assert.equal(rest.length, 2)
  assert.equal(new Set([...page, ...rest].map((x) => x.entries.id)).size, 4)
})
test("concurrent refreshes share one fetch and do not revive a deleted subscription", async (t) => {
  const { store, login, call } = await start(t)
  await login()
  const f = await store.subscribe(feed)
  let calls = 0
  const gate = Promise.withResolvers<void>()
  store.fetchSource = async (url) => {
    calls++
    await gate.promise
    return source(url)
  }
  const first = store.refresh()
  const second = store.refresh()
  await call("/subscriptions", "DELETE", { feedId: String(f.id) })
  gate.resolve()
  await Promise.all([first, second])
  assert.equal(calls, 1)
  assert.equal(store.feeds().length, 0)
  assert.equal(store.list({}).length, 0)
})
test("mobile reader requires a session and keeps phones on the self-hosted origin", async (t) => {
  const { call, login } = await start(t)
  assert.equal((await call("/mobile")).status, 401)
  await login()
  assert.match(await (await call("/mobile")).text(), /local\/mobile.js/)
  for (const ua of ["iPhone", "Android Mobile"]) {
    const r = await call("/", "GET", undefined, undefined, {
      "user-agent": ua,
      accept: "text/html",
    })
    assert.match(await r.text(), /local\/mobile.js/)
  }
  assert.equal((await call("/local/mobile.js")).status, 200)
})
test("exported RSSHub routes use public episode and discount data safely", async (t) => {
  const pid = "a".repeat(24),
    eid = "b".repeat(24)
  const podcast = {
    pid,
    title: "Podcast",
    episodes: [
      {
        eid,
        title: "Test & more",
        description: "<script>bad()</script>hello",
        pubDate: "2026-11-10T00:00:00Z",
      },
    ],
  }
  const store = new Store(":memory:", async (url) => ({
    url,
    type: "text/html",
    bytes: Buffer.from(
      url.includes("xiaoyuzhoufm.com")
        ? `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { podcast } } }).replaceAll("<", "\\u003c")}</script>`
        : JSON.stringify({
            objects: [{ id: 1, app: { name: "App" }, published_at: 1689606180, content: "A note" }],
          }),
    ),
  }))
  t.after(() => store.db.close())
  for (const route of [`xiaoyuzhou/podcast/${pid}`, "appstore/xianmian"])
    await store.subscribe({ ...feed, url: `https://rsshub.app/${route}` })
  await store.refresh()
  const items = store.list({})
  assert.equal(items.length, 2)
  assert.equal(items[0].entries.url, `https://www.xiaoyuzhoufm.com/episode/${eid}`)
  assert.doesNotMatch(store.entry(items[0].entries.id).content, /script|bad\(/)
  await assert.rejects(
    store.subscribe({ ...feed, url: `https://rsshub.app/xiaoyuzhou/podcast/${eid}` }),
  )
})

test("language preferences are independent, authenticated and kept apart from app settings", async (t) => {
  const { call, login } = await start(t)
  const path = "/local/ai-languages"
  assert.equal((await call(path)).status, 401)
  await login()
  const patch = (action: string, language: string) => call(path, "PATCH", { action, language })
  const preferences = async () => (await (await call(path)).json()).preferences
  assert.deepEqual(await preferences(), { summary: "", translation: "" })
  await patch("summary", "zh-CN")
  await patch("translation", "en")
  assert.equal((await patch("summary", "constructor")).status, 400)
  assert.equal((await patch("other", "en")).status, 400)
  assert.deepEqual(await preferences(), { summary: "zh-CN", translation: "en" })
  assert.equal((await (await call("/settings")).json()).settings["local-ai"], undefined)
  await patch("summary", "")
  assert.deepEqual(await preferences(), { summary: "", translation: "en" })
})

test("bilingual HTML preserves markup and pairs reordered, escaped translations with the right text", async (t) => {
  const { store } = await start(t)
  await store.subscribe(feed)
  const id = store.list({})[0].entries.id
  const body =
    '<p>A &amp; <a href="https://example.org">B</a>.</p><img src="/media/key" /><h2>Title</h2><ul><li>First<br />Second</li></ul><pre><code>skip()</code></pre>Last'
  store.db.prepare("UPDATE articles SET content=? WHERE id=?").run(body, id)
  let calls = 0
  const run = createAI(store, "test-key", "model", async (_, options) => {
    calls++
    const { messages, response_format } = JSON.parse(String(options?.body))
    assert.equal(response_format.type, "json_object")
    const entries = Object.entries(JSON.parse(messages[1].content))
    assert.deepEqual(
      entries.map(([, value]) => value),
      ["First", "A & B.", "Title", "First", "Second", "Last"],
    )
    const content = JSON.stringify(
      Object.fromEntries(entries.reverse().map(([key, val]) => [key, `译${val}<b>`])),
    )
    return Response.json({ choices: [{ message: { content } }] })
  })
  const result = await run(id, "translation", "zh-CN")
  assert.ok("html" in result)
  assert.equal(result.title, "译First<b>")
  assert.match(
    result.html,
    /B<\/a>\.<span lang="zh-CN" dir="auto">译A &amp; B\.&lt;b&gt;<\/span><\/p>/,
  )
  assert.equal(result.html.replace(/<span [^>]+>[^<]*<\/span>/g, ""), body)
  assert.equal((await run(id, "translation", "zh-CN")).cached, true)
  await run(id, "translation", "en")
  assert.equal(calls, 2)
  assert.deepEqual(segmentArticle("T", "text\n\nmore").texts, ["T", "text", "more"])
})

test("long paragraphs reassemble, malformed and incomplete responses never populate the cache", async (t) => {
  const text = `${"a".repeat(4499)}🌍${"b".repeat(4500)}`
  const chunks: string[] = []
  const parts = await translateBlocks(["Title", text, "Next"], async (input) => {
    chunks.push(...Object.values<string>(JSON.parse(input)))
    return input
  })
  assert.ok(chunks.every((c) => c.length <= 4500 && !c.includes("�")))
  assert.equal(parts[1].replaceAll(" ", ""), text)
  assert.equal(parts[2], "Next")
  const { store } = await start(t)
  await store.subscribe(feed)
  const id = store.list({})[0].entries.id
  for (const content of ["no json", '{"0_0":"Title"}', '{"0_0":"Title","1_1":" "}']) {
    const run = createAI(store, "test-key", "model", async () =>
      Response.json({ choices: [{ message: { content } }] }),
    )
    await assert.rejects(run(id, "translation"))
  }
  assert.equal(store.db.prepare("SELECT count(*) n FROM ai").get()?.n, 0)
})

test("Gemini provider works alongside DeepSeek with isolated cache and user switching", async (t) => {
  const store = new Store(":memory:", source)
  const calls: string[] = []
  const send: typeof fetch = async (url, options) => {
    const target = String(url)
    calls.push(target)
    const body = JSON.parse(String(options?.body))
    if (target.startsWith("https://generativelanguage.googleapis.com/")) {
      assert.equal(
        target,
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
      )
      assert.equal(new Headers(options?.headers).get("x-goog-api-key"), "gemini-key")
      const isTranslation = body.generationConfig?.responseMimeType === "application/json"
      const text = isTranslation
        ? JSON.stringify(
            Object.fromEntries(
              Object.entries(JSON.parse(body.contents[0].parts[0].text)).map(([k, v]) => [
                k,
                `G:${String(v)}`,
              ]),
            ),
          )
        : "gemini-summary"
      return Response.json({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [{ text: "internal thought", thought: true }, { text }],
            },
          },
        ],
      })
    }
    assert.equal(target, "https://api.deepseek.com/chat/completions")
    assert.equal(new Headers(options?.headers).get("authorization"), "Bearer deepseek-key")
    return Response.json({ choices: [{ message: { content: "deepseek-summary" } }] })
  }
  const app = createApp(store, {
    password,
    key: "deepseek-key",
    geminiKey: "gemini-key",
    send,
  })
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r))
  const addr = app.address()
  assert(addr && typeof addr === "object")
  const origin = `http://127.0.0.1:${addr.port}`
  t.after(() => {
    app.closeAllConnections()
    app.close()
    store.db.close()
  })
  let cookie = ""
  const call = (path: string, method = "GET", b?: unknown) =>
    fetch(origin + path, {
      method,
      headers: { cookie, origin, "content-type": "application/json" },
      body: b === undefined ? undefined : JSON.stringify(b),
    })
  const loginRes = await call("/better-auth/sign-in/email", "POST", { password })
  assert.equal(loginRes.status, 200)
  cookie = loginRes.headers.get("set-cookie")!.split(";")[0]

  await store.subscribe(feed)
  const id = store.list({})[0].entries.id

  // Defaults to Gemini when Gemini key is configured and AI_PROVIDER is not pinned.
  const initialSettings = await (await call("/local/ai-languages")).json()
  assert.equal(initialSettings.provider, "gemini")
  assert.equal(initialSettings.providers.length, 2)

  const geminiSummary = await (
    await call("/local/ai", "POST", { id, action: "summary", language: "zh-CN" })
  ).json()
  assert.deepEqual(geminiSummary, { text: "gemini-summary", cached: false })

  const geminiTranslation = await (
    await call("/local/ai", "POST", { id, action: "translation", language: "zh-CN" })
  ).json()
  assert.equal(geminiTranslation.title, "G:First")

  // Rejects unknown provider.
  assert.equal((await call("/local/ai-languages", "PATCH", { provider: "unknown" })).status, 400)
  assert.equal(
    (await call("/local/ai", "POST", { id, action: "summary", provider: "unknown" })).status,
    400,
  )

  // Switch to DeepSeek and verify separate cache + provider routing.
  const switched = await (
    await call("/local/ai-languages", "PATCH", { provider: "deepseek" })
  ).json()
  assert.equal(switched.provider, "deepseek")
  assert.deepEqual(switched.preferences, { summary: "", translation: "" })

  const deepseekSummary = await (
    await call("/local/ai", "POST", { id, action: "summary", language: "zh-CN" })
  ).json()
  assert.deepEqual(deepseekSummary, { text: "deepseek-summary", cached: false })

  // Switching back to Gemini hits the Gemini cache without a new API call.
  await call("/local/ai-languages", "PATCH", { provider: "gemini" })
  const cachedGemini = await (
    await call("/local/ai", "POST", { id, action: "summary", language: "zh-CN" })
  ).json()
  assert.equal(cachedGemini.text, "gemini-summary")
  assert.equal(cachedGemini.cached, true)
  assert.equal(calls.length, 3)

  // Gemini MAX_TOKENS or HTTP error never caches.
  const failing = createAI(store, {
    gemini: { key: "gemini-key", model: "gemini-2.5-flash" },
    send: async () =>
      Response.json({
        candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "cut" }] } }],
      }),
  })
  await assert.rejects(failing(id, "summary", "en", "gemini"))
})

test("bilingual translation skips non-translatable blocks, coerces JSON primitives, strips fences and retries omitted keys", async (t) => {
  const { store } = await start(t)
  await store.subscribe(feed)
  const id = store.list({})[0].entries.id
  store.db
    .prepare("UPDATE articles SET title=?, content=? WHERE id=?")
    .run("Release 2026", "<p>2026</p><p>---</p><p>Hello world</p><p>Second line</p>", id)

  const seenBatches: Record<string, string>[] = []
  let omittedOnce = false
  const run = createAI(store, {
    gemini: { key: "gemini-key", model: "gemini-2.5-flash" },
    send: async (_url, options) => {
      const req = JSON.parse(String(options?.body))
      // Thinking disabled for gemini-2.5-flash
      assert.deepEqual(req.generationConfig?.thinkingConfig, { thinkingBudget: 0 })
      const batch = JSON.parse(req.contents[0].parts[0].text) as Record<string, string>
      seenBatches.push(batch)
      const values = Object.values(batch)
      assert.ok(!values.includes("2026"), "Numeric-only paragraph should not be sent to LLM")
      assert.ok(!values.includes("---"), "Punctuation-only paragraph should not be sent to LLM")
      const entries = Object.entries(batch)
      let out: Record<string, unknown>
      if (!omittedOnce && entries.length >= 2) {
        omittedOnce = true
        // Omit last key once and return a number for another key
        out = Object.fromEntries(
          entries.slice(0, -1).map(([k, v], idx) => [k, idx === 0 ? 2026 : `译:${v}`]),
        )
      } else {
        out = Object.fromEntries(entries.map(([k, v]) => [k, `译:${v}`]))
      }
      return Response.json({
        candidates: [
          {
            finishReason: "STOP",
            content: { parts: [{ text: `\`\`\`json\n${JSON.stringify(out)}\n\`\`\`` }] },
          },
        ],
      })
    },
  })
  const result = await run(id, "translation", "zh-CN", "gemini")
  assert.ok("html" in result)
  assert.equal(result.title, "2026")
  assert.match(result.html, /2026<span lang="zh-CN" dir="auto">2026<\/span>/)
  assert.match(result.html, /---<span lang="zh-CN" dir="auto">---<\/span>/)
  assert.match(result.html, /Hello world<span lang="zh-CN" dir="auto">译:Hello world<\/span>/)
  assert.match(result.html, /Second line<span lang="zh-CN" dir="auto">译:Second line<\/span>/)
  assert.equal(seenBatches.length, 2, "Expected exactly one targeted retry for the omitted key")
  assert.equal(Object.keys(seenBatches[1]).length, 1)

  // Non-flash Gemini model must NOT set thinkingBudget: 0
  let proConfig: Record<string, unknown> | undefined
  const pro = createAI(store, {
    gemini: { key: "gemini-key", model: "gemini-2.5-pro" },
    send: async (_url, options) => {
      const req = JSON.parse(String(options?.body))
      proConfig = req.generationConfig
      return Response.json({
        candidates: [{ finishReason: "STOP", content: { parts: [{ text: "pro-summary" }] } }],
      })
    },
  })
  await pro(id, "summary", "en", "gemini")
  assert.equal(proConfig?.thinkingConfig, undefined)
})

test("incremental translateRange merges shared block cache and avoids duplicate calls on full translation", async (t) => {
  const { store } = await start(t)
  await store.subscribe(feed)
  const id = store.list({})[0].entries.id
  store.db
    .prepare("UPDATE articles SET title=?, content=? WHERE id=?")
    .run("Title", "<p>One</p><p>Two</p><p>Three</p><p>Four</p>", id)

  let calls = 0
  const run = createAI(store, "test-key", "deepseek-flash", async (_url, options) => {
    calls++
    const req = JSON.parse(String(options?.body))
    const batch = JSON.parse(req.messages[1].content) as Record<string, string>
    const content = JSON.stringify(
      Object.fromEntries(Object.entries(batch).map(([k, v]) => [k, `ZH:${v}`])),
    )
    return Response.json({ choices: [{ message: { content } }] })
  })

  const first = await run.translateRange(id, "zh-CN", { start: 0, count: 2 })
  assert.equal(first.total, 5)
  assert.equal(first.translatedCount, 2)
  assert.equal(first.done, false)
  assert.equal(first.nextStart, 2)
  assert.equal(first.title, "ZH:Title")
  assert.match(first.html, /One<span lang="zh-CN" dir="auto">ZH:One<\/span>/)
  assert.doesNotMatch(first.html, /ZH:Two/)
  assert.equal(calls, 1)

  // Repeat first chunk hits cache with zero LLM calls
  const repeat = await run.translateRange(id, "zh-CN", { start: 0, count: 2 })
  assert.equal(repeat.cached, true)
  assert.equal(calls, 1)

  // Remaining chunk finishes the article and populates the full-article cache
  const second = await run.translateRange(id, "zh-CN", { start: 2, count: 4 })
  assert.equal(second.translatedCount, 5)
  assert.equal(second.done, true)
  assert.equal(second.nextStart, null)
  assert.match(second.html, /ZH:One/)
  assert.match(second.html, /ZH:Four/)
  assert.equal(calls, 2)

  // Full-article translation now hits full cache with zero extra calls
  const full = await run(id, "translation", "zh-CN")
  assert.equal(full.cached, true)
  assert.equal(calls, 2)
})

test("rejects non-string, object-coercing, and malformed sign-in payloads without issuing cookies", async (t) => {
  const objectPassword = "[object Object]"
  const { call } = await start(t, ":memory:", objectPassword)
  for (const payload of [
    { password: {} },
    { password: [objectPassword] },
    { password: null },
    { password: true },
    {},
    { password: objectPassword, email: null },
  ]) {
    const res = await call("/better-auth/sign-in/email", "POST", payload)
    assert.equal(res.status, 401)
    assert.equal(res.headers.get("set-cookie"), null)
  }

  // Valid string password succeeds and resets the failure counter.
  const okRes = await call("/better-auth/sign-in/email", "POST", { password: objectPassword })
  assert.equal(okRes.status, 200)
  assert.match(okRes.headers.get("set-cookie") || "", /^ff_session=[0-9a-f]{64};/)

  // Non-object and malformed JSON payloads fail with 400 and still count toward rate limiting.
  for (const rawBody of ["null", "[]", "123", JSON.stringify(objectPassword), "{bad", ""]) {
    const res = await call("/better-auth/sign-in/email", "POST", rawBody)
    assert.equal(res.status, 400)
    assert.equal(res.headers.get("set-cookie"), null)
  }
  for (let i = 0; i < 2; i++) {
    const res = await call("/better-auth/sign-in/email", "POST", {})
    assert.equal(res.status, 401)
    assert.equal(res.headers.get("set-cookie"), null)
  }
  assert.equal(
    (await call("/better-auth/sign-in/email", "POST", { password: objectPassword })).status,
    429,
  )

  const numericPassword = "123456789012"
  const numeric = await start(t, ":memory:", numericPassword)
  const numericAttempt = await numeric.call("/better-auth/sign-in/email", "POST", {
    password: Number(numericPassword),
  })
  assert.equal(numericAttempt.status, 401)
  assert.equal(numericAttempt.headers.get("set-cookie"), null)
  assert.equal(
    (await numeric.call("/better-auth/sign-in/email", "POST", { password: numericPassword }))
      .status,
    200,
  )
})

test("rejects missing, invalid, and nonexistent entry IDs on collection endpoints", async (t) => {
  const { store, call, login } = await start(t)
  await login()
  await store.subscribe(feed)
  const id = store.list({})[0].entries.id

  assert.equal((await call("/collections")).status, 400)
  assert.equal((await call("/collections?entryId=abc")).status, 400)
  assert.equal((await call("/collections?entryId=999999")).status, 404)

  for (const method of ["POST", "DELETE"] as const) {
    assert.equal((await call("/collections", method, {})).status, 400)
    assert.equal((await call("/collections", method, null)).status, 400)
    assert.equal((await call("/collections", method, [])).status, 400)
    assert.equal((await call("/collections", method, "{bad")).status, 400)
    for (const invalidEntryId of ["", "0", "-1", "abc", null, Number(id), [id]]) {
      assert.equal((await call("/collections", method, { entryId: invalidEntryId })).status, 400)
    }
    assert.equal((await call("/collections", method, { entryId: "999999" })).status, 404)
  }

  assert.equal((await call("/collections", "POST", { entryId: id })).status, 200)
  assert.equal((await (await call(`/collections?entryId=${id}`)).json()).data, true)
  assert.equal((await call("/collections", "DELETE", { entryId: id })).status, 200)
  assert.equal((await (await call(`/collections?entryId=${id}`)).json()).data, false)
  // Unstarring an existing unstarred entry stays idempotent without falsely succeeding on missing IDs.
  assert.equal((await call("/collections", "DELETE", { entryId: id })).status, 200)
})

test("settings PATCH preserves other clients’ preferences and accepts explicit resets", async (t) => {
  const { call, login } = await start(t)
  const path = "/settings/general"
  const patch = async (body: unknown) => (await call(path, "PATCH", body)).status
  const readSettings = async () => (await (await call("/settings")).json()).settings
  assert.equal(await patch({ language: "zh-CN" }), 401)
  await login()
  const first = { language: "zh-CN", unread: true, note: "keep", pinned: [1], nested: { a: 1 } }
  assert.equal(await patch(first), 200)
  assert.equal((await call("/settings/appearance", "PATCH", { size: 18 })).status, 200)
  const edits = { unread: false, note: null, pinned: [], nested: { b: 2 } }
  assert.equal(await patch(edits), 200)
  assert.equal(await patch({}), 200)
  const expectedSettings = { general: { ...first, ...edits }, appearance: { size: 18 } }
  assert.deepEqual(await readSettings(), expectedSettings)

  // Invalid payloads and prototype-sensitive keys fail with 400 and leave persisted settings untouched.
  for (const invalidBody of [
    undefined,
    "",
    "   ",
    null,
    [],
    123,
    true,
    JSON.stringify("plain-string"),
    "{bad",
    '{"__proto__":{"polluted":true},"language":"ja"}',
    '{"constructor":{"polluted":true}}',
    '{"prototype":{"polluted":true}}',
  ]) {
    assert.equal((await call("/settings/general", "PATCH", invalidBody)).status, 400)
  }
  assert.equal(Object.hasOwn(Object.prototype, "polluted"), false)
  assert.deepEqual(await readSettings(), expectedSettings)
})
