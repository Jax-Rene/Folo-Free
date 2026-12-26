import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:https"
import { tmpdir } from "node:os"
import { after, test } from "node:test"
import { getCACertificates, setDefaultCACertificates } from "node:tls"

import { join } from "pathe"

import { createApp } from "../server.ts"
import { Store } from "../store.ts"

const password = randomUUID()
const email = `${randomUUID()}@example.org`
const dir = mkdtempSync(join(tmpdir(), "android-contract-"))
const key = join(dir, "key.pem")
const cert = join(dir, "cert.pem")
const opensslConfig = join(dir, "openssl.cnf")
writeFileSync(
  opensslConfig,
  "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=IP:127.0.0.1\n",
)
const previous = getCACertificates("default")
after(() => {
  setDefaultCACertificates(previous)
  rmSync(dir, { recursive: true, force: true })
})
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=localhost",
    "-config",
    opensslConfig,
    "-keyout",
    key,
    "-out",
    cert,
  ],
  { stdio: "ignore" },
)
setDefaultCACertificates([readFileSync(cert, "utf8")])
const url = "https://example.org/folo-fixture.xml"
const articleTitle = "Folo Android contract fixture"
const samplePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
)
const rss = `<rss version="2.0"><channel><title>Contract fixture</title><link>https://example.org</link><item><guid>fixture-1</guid><title>${articleTitle}</title><description><![CDATA[<p>Fixture article body.</p><img src="https://example.org/hero.png" alt="Hero" />]]></description><link>https://example.org/article</link></item></channel></rss>`

for (const nativeReader of [false, true]) {
  test(`checks isolated reading and native login with flag ${nativeReader}`, async (t) => {
    const store = new Store(":memory:", async (targetUrl) =>
      targetUrl.endsWith(".png")
        ? { url: targetUrl, bytes: samplePng, type: "image/png" }
        : { url: targetUrl, bytes: Buffer.from(rss), type: "text/xml" },
    )
    const app = createServer({ key: readFileSync(key), cert: readFileSync(cert) })
    await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve))
    t.after(() => {
      app.closeAllConnections()
      app.close()
      store.db.close()
    })
    const addr = app.address()
    assert(addr && typeof addr === "object")
    const base = `https://127.0.0.1:${addr.port}`
    const readerApp = createApp(store, {
      password,
      email,
      nativeReader,
      origin: base,
      androidUpdateDir: dir,
    })
    app.on("request", (req, res) => readerApp.emit("request", req, res))
    await store.subscribe({ url, title: "Fixture", category: "" })

    const headers = { "content-type": "application/json" }
    const signin = (
      extra: Record<string, string>,
      credentials: { password: string; email?: string } = { password },
    ) =>
      fetch(`${base}/better-auth/sign-in/email`, {
        method: "POST",
        headers: { ...headers, ...extra },
        body: JSON.stringify(credentials),
      })

    // Represent a native network client without a browser Origin.
    const native = await signin({ "x-client-id": "android-fixture", "expo-origin": "folo://" })
    assert.equal(native.status, 403)
    assert.equal(native.headers.get("set-cookie"), null)

    // Check existing supported Web flow with two independently authenticated sessions.
    const signinWeb = async () => {
      const response = await signin({ origin: base })
      assert.equal(response.status, 200)
      const cookie = response.headers.get("set-cookie")?.split(";")[0]
      assert(cookie)
      return cookie
    }
    const qa = { "x-folo-native": "android-reader-v1", "expo-origin": "folo-selfhost-qa://" }
    const probe = await fetch(`${base}/better-auth/get-session`, { headers: qa })
    assert.equal(probe.status, nativeReader ? 401 : 403)
    assert.equal(probe.headers.get("x-folo-native"), nativeReader ? "android-reader-v1" : null)
    assert.equal(probe.headers.get("set-cookie"), null)
    assert.equal((await signin(qa, { password: randomUUID() })).status, nativeReader ? 401 : 403)
    // Older clients send an email. Only the configured one may be used.
    const mismatch = await signin(qa, { password, email: "other@example.org" })
    assert.equal(mismatch.status, nativeReader ? 401 : 403)
    assert.equal(mismatch.headers.get("set-cookie"), null)
    assert.equal((await signin(qa, { password, email })).status, nativeReader ? 200 : 403)
    const response = await signin(qa)
    if (nativeReader) assert.match(response.headers.get("set-cookie") || "", /HttpOnly;.*Secure/)
    assert.equal(response.status, nativeReader ? 200 : 403)
    assert.equal((await signin({ ...qa, origin: base })).status, 403)
    assert.equal((await signin({ ...qa, "sec-fetch-site": "same-origin" })).status, 403)
    assert.equal((await signin({ ...qa, "expo-origin": "folo://" })).status, 403)
    const qaCookie = response.headers.get("set-cookie")?.split(";")[0]
    if (nativeReader) assert.match(qaCookie || "", /^folo-selfhost\.session_token=[0-9a-f]{64}$/)
    else assert.equal(qaCookie, undefined)
    const writer = qaCookie ?? (await signinWeb())
    const reader = await signinWeb()
    assert.notEqual(writer, reader)
    const request = (
      cookie: string,
      path: string,
      method = "GET",
      body?: Record<string, unknown>,
    ) =>
      fetch(base + path, {
        method,
        headers: { ...headers, cookie, ...(cookie === qaCookie ? qa : { origin: base }) },
        body: body ? JSON.stringify(body) : undefined,
      })
    const update = "/local/android-update"
    const download = `${update}.apk`
    for (const path of [update, download]) {
      assert.equal((await fetch(base + path, { headers: qa })).status, nativeReader ? 401 : 403)
      assert.equal((await request(reader, path)).status, 404)
    }
    if (nativeReader) {
      assert.deepEqual(await (await request(writer, update)).json(), { release: null })
      const bytes = Buffer.from("isolated release fixture")
      const sha256 = createHash("sha256").update(bytes).digest("hex")
      const manifest = join(dir, "latest.json")
      const release = {
        versionCode: 4,
        versionName: "0.6.7",
        packageName: "dev.jaxrene.folo.selfhost.reader",
        sha256,
        size: bytes.length,
      }
      const publish = (fields = {}) =>
        writeFileSync(manifest, JSON.stringify({ ...release, ...fields }))
      for (const fields of [
        { sha256: "../key.pem" },
        { versionCode: 1.5 },
        { versionName: "test" },
        { size: -1 },
        { packageName: "other" },
      ]) {
        publish(fields)
        assert.equal((await request(writer, update)).status, 503)
      }
      publish({ ignored: "not published" })
      assert.deepEqual(await (await request(writer, update)).json(), { release })
      const url = `${download}?sha256=${sha256}`
      assert.equal((await request(writer, download)).status, 404)
      assert.equal((await request(writer, `${download}?sha256=../key.pem`)).status, 404)
      assert.equal((await request(reader, url)).status, 404)
      const apk = join(dir, `${sha256}.apk`)
      writeFileSync(apk, bytes.subarray(1))
      assert.equal((await request(writer, url)).status, 503)
      writeFileSync(apk, bytes)
      const response = await request(writer, url)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get("cache-control"), "private, no-store")
      assert.equal(response.headers.get("content-length"), String(bytes.length))
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
      publish({ sha256: "a".repeat(64) })
      assert.equal((await request(writer, url)).status, 404)
    }
    const unread = async () =>
      (await (await request(reader, "/entries", "POST", { read: false })).json()).data
    const subscriptions = await request(writer, "/subscriptions")
    assert.equal((await subscriptions.json()).data.length, 1)
    const list = (await (await request(writer, "/entries", "POST", { read: false })).json()).data
    assert.equal((await unread()).length, 1)
    assert.equal(list.length, 1)
    assert.equal(list[0].entries.title, articleTitle)
    const id = list[0].entries.id as string
    const detail = await request(writer, `/entries?id=${encodeURIComponent(id)}`)
    assert.equal(detail.status, 200)
    assert.match((await detail.json()).data.entries.content, /Fixture article body/)
    const summary = `/ai/summary?id=${id}&language=zh-CN&target=content`
    const translate = "/ai/translation"
    const languages = "/local/ai-languages"
    const change = { action: "translation", language: "ja" }
    assert.equal((await request(reader, translate, "POST", { id, language: "ja" })).status, 404)
    for (const [path, method] of [
      [translate, "POST"],
      [languages, "GET"],
      [languages, "PATCH"],
    ]) {
      assert.equal(
        (await fetch(base + path, { method, headers: { ...qa, cookie: reader } })).status,
        nativeReader ? 401 : 403,
      )
    }
    assert.equal((await request(reader, summary)).status, 404)
    assert.equal(
      (await fetch(base + summary, { headers: { ...qa, cookie: reader } })).status,
      nativeReader ? 401 : 403,
    )
    if (nativeReader) {
      assert.equal((await request(writer, "/ai/summary")).status, 400)
      assert.equal((await request(writer, `/ai/summary?id=${id}&language=constructor`)).status, 400)
      assert.equal((await request(writer, `/ai/summary?id=${id}&target=other`)).status, 400)
      assert.equal((await request(writer, "/ai/summary?id=123")).status, 404)
      assert.equal((await request(writer, summary)).status, 503)
      for (const language of ["", "constructor", "xx", null, ["ja"]]) {
        assert.equal((await request(writer, translate, "POST", { id, language })).status, 400)
      }
      assert.equal((await request(writer, translate, "POST", { language: "ja" })).status, 400)
      assert.equal((await request(writer, translate, "POST", { id, language: "ja" })).status, 503)
      for (const invalidRange of [
        { start: -1, count: 2 },
        { start: 0, count: 0 },
        { start: 0, count: 25 },
        { start: "0", count: 2 },
      ]) {
        assert.equal(
          (await request(writer, translate, "POST", { id, language: "ja", ...invalidRange }))
            .status,
          400,
        )
      }
      assert.equal(
        (await request(writer, translate, "POST", { id, language: "ja", start: 0, count: 2 }))
          .status,
        503,
      )
      assert.equal(
        (await request(writer, languages, "PATCH", { ...change, language: "xx" })).status,
        400,
      )
      assert.equal(
        (await request(writer, languages, "PATCH", { ...change, action: "other" })).status,
        400,
      )
      const saved = await request(writer, languages, "PATCH", change)
      assert.deepEqual((await saved.json()).preferences, { summary: "", translation: "ja" })
      assert.deepEqual((await (await request(reader, languages)).json()).preferences, {
        summary: "",
        translation: "ja",
      })
      assert.equal(
        (await request(writer, "/local/ai", "POST", { id, action: "summary" })).status,
        404,
      )
    }
    const mark = await request(writer, "/reads", "POST", { entryIds: [id] })
    assert.equal(mark.status, 200)
    assert.deepEqual(await unread(), [])
    assert.equal((await (await request(reader, `/entries?id=${id}`)).json()).data.read, true)
    if (nativeReader) {
      // Starring and unstarring synchronize with the shared database.
      assert.equal((await request(writer, "/collections", "POST", { entryId: id })).status, 200)
      assert.equal((await (await request(writer, `/collections?id=${id}`)).json()).data, true)
      assert.ok((await (await request(reader, `/entries?id=${id}`)).json()).data.collections)
      assert.equal((await request(writer, "/collections", "DELETE", { entryId: id })).status, 200)
      assert.equal((await (await request(writer, `/collections?id=${id}`)).json()).data, false)
      assert.equal(
        (await (await request(reader, `/entries?id=${id}`)).json()).data.collections,
        undefined,
      )

      // General and appearance settings sync through the native session.
      assert.equal(
        (await request(writer, "/settings/general", "PATCH", { unreadOnly: true })).status,
        200,
      )
      assert.equal(
        (await request(writer, "/settings/appearance", "PATCH", { colorScheme: "dark" })).status,
        200,
      )
      const syncedSettings = await (await request(writer, "/settings")).json()
      assert.equal(syncedSettings.settings.general.unreadOnly, true)
      assert.equal(syncedSettings.settings.appearance.colorScheme, "dark")

      // Embedded article media requires an authenticated native session.
      const detailJson = await (await request(writer, `/entries?id=${id}`)).json()
      const mediaMatch = String(detailJson.data.entries.content).match(
        /src="https:\/\/127\.0\.0\.1:\d+(\/media\/[a-f0-9]+)"/,
      )
      assert.ok(mediaMatch?.[1], "Expected rewritten /media/ path in article HTML")
      const mediaPath = mediaMatch[1]
      assert.equal((await fetch(base + mediaPath, { headers: qa })).status, 401)
      assert.equal(
        (await fetch(base + mediaPath, { headers: { ...qa, cookie: reader } })).status,
        401,
      )
      const nativeMedia = await request(writer, mediaPath)
      assert.equal(nativeMedia.status, 200)
      assert.equal(nativeMedia.headers.get("content-type"), "image/png")
      assert.deepEqual(Buffer.from(await nativeMedia.arrayBuffer()), samplePng)

      const whoami = await request(writer, "/better-auth/get-session")
      assert.equal(whoami.status, 200)
      assert.equal((await whoami.json()).user.email, email)
      assert.equal(
        (await fetch(`${base}/entries?id=${id}`, { headers: { cookie: writer } })).status,
        401,
      )
      assert.equal(
        (await fetch(`${base}/entries?id=${id}`, { headers: { cookie: reader, ...qa } })).status,
        401,
      )
      assert.equal(
        (await request(writer, "/subscriptions", "DELETE", { feedIdList: ["1"] })).status,
        404,
      )
      const end = await request(writer, "/better-auth/sign-out", "POST")
      assert.equal(end.status, 200)
      assert.equal(end.headers.get("clear-site-data"), null)
      assert.match(end.headers.get("set-cookie") || "", /Max-Age=0/)
      assert.equal((await request(writer, "/better-auth/get-session")).status, 401)
      assert.equal((await request(reader, "/better-auth/get-session")).status, 200)
    }
  })
}
