import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import type { TestContext } from "node:test"
import { test } from "node:test"

import { join } from "pathe"

import { createAI } from "../ai.ts"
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
async function start(t: TestContext, file = ":memory:") {
  const store = new Store(file, source)
  const app = createApp(store, { password })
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
  const call = (path: string, method = "GET", b?: unknown, from = origin) =>
    fetch(origin + path, {
      method,
      headers: { cookie, origin: from },
      body: typeof b === "string" ? b : JSON.stringify(b),
      redirect: "manual",
    })
  const login = async () => {
    const res = await call("/better-auth/sign-in/email", "POST", { password })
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
    return Response.json({ choices: [{ message: { content: "test-result" } }] })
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
