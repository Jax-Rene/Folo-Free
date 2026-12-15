import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, randomUUID, X509Certificate } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:https"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import { setDefaultCACertificates } from "node:tls"

import { FollowClient } from "@follow-app/client-sdk"
import { chromium, expect } from "@playwright/test"
import { join } from "pathe"

import {
  createMobileAuthCookieSyncPlugin,
  createSessionAwareAuthCookieStorage,
} from "../../apps/mobile/src/lib/auth-cookie-sync.ts"
import { createApp } from "../server.ts"
import { Store } from "../store.ts"

// Only the OS bindings are simulated. The Expo plugin handles Set-Cookie and storage.
const bindings = new Map([
  [
    "react-native",
    'export const Platform = { OS: "android" }, AppState = { addEventListener: () => ({ remove() {} }) }',
  ],
  ["expo-constants", "export default {}"],
  ["expo-linking", 'export const createURL = (path, { scheme }) => scheme + "://" + path'],
  ["expo-network", "export const addNetworkStateListener = () => ({ remove() {} })"],
])
const hooks = registerHooks({
  resolve(specifier, context, next) {
    const stub = bindings.get(specifier)
    return stub
      ? { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(stub)}` }
      : next(specifier, context)
  },
})
const { expoClient, storageAdapter } = await import("@better-auth/expo/client")
const { createAuthClient } = await import("better-auth/client")

// The SDK talks to the same disposable HTTPS server as a real browser. No device is implied.
const dir = mkdtempSync(join(tmpdir(), "reader-https-"))
const password = randomUUID()
const email = `${randomUUID()}@example.org`
const rss =
  "<rss version='2.0'><channel><title>Fixture</title><link>https://example.org</link><item><guid>fixture-one</guid><title>Isolated article</title><description>Rendered fixture paragraph</description><link>https://example.org/article</link></item></channel></rss>"
const store = new Store(":memory:", async (url) => ({
  url,
  type: "text/xml",
  bytes: Buffer.from(rss),
}))
let browser, server
try {
  const key = join(dir, "key.pem")
  const crt = join(dir, "cert.pem")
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
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      crt,
    ],
    { stdio: "ignore" },
  )
  const cert = readFileSync(crt)
  const pin = createHash("sha256")
    .update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" }))
    .digest("base64")
  setDefaultCACertificates([cert.toString()])
  server = createServer({ cert, key: readFileSync(key) })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const origin = `https://127.0.0.1:${server.address().port}`
  const summaryText = "- Isolated fixture summary"
  let summaryCalls = 0
  let translationCalls = 0
  const app = createApp(store, {
    password,
    email,
    origin,
    nativeReader: true,
    key: randomUUID(),
    send: async (_url, init) => {
      const { messages } = JSON.parse(init.body)
      const target = messages[0].content.match(
        /Translate each value of the input JSON object into ([a-z-]+)\./i,
      )?.[1]
      if (target) {
        const source = JSON.parse(messages[1].content)
        assert.deepEqual(Object.values(source), ["Isolated article", "Rendered fixture paragraph"])
        const [title, body] = Object.keys(source)
        const content = JSON.stringify({
          [body]: `Translated body ${target}`,
          [title]: `Translated heading ${target}`,
        })
        translationCalls++
        return Response.json({ choices: [{ message: { content } }] })
      }
      assert.match(messages[0].content, /Summarize the article/)
      assert.match(messages[1].content, /Rendered fixture paragraph/)
      summaryCalls++
      const content = messages[0].content.includes("points in ja.")
        ? `${summaryText} ja`
        : summaryText
      return Response.json({ choices: [{ message: { content } }] })
    },
  })
  server.on("request", (req, res) => app.emit("request", req, res))
  await store.subscribe({
    url: "https://example.org/fixture.xml",
    title: "Fixture reader",
    category: "",
  })
  // Keep the renderer assertion distinct from any list preview.
  store.db.prepare("UPDATE articles SET description = ?").run("Preview only")
  const headers = {
    "x-folo-native": "android-reader-v1",
    "expo-origin": "folo-selfhost-qa://",
    "content-type": "application/json",
  }
  const saved = new Map()
  const deviceStorage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: (key) => saved.delete(key),
  }
  const newAuthClient = () => {
    const storagePrefix = "follow_selfhost_qa_auth"
    const cookieKey = `${storagePrefix}_cookie`
    const storage = createSessionAwareAuthCookieStorage({
      cookieKey,
      storage: deviceStorage,
      onSessionChange() {},
    })
    const adapter = storageAdapter(storage)
    return createAuthClient({
      baseURL: `${origin}/better-auth`,
      fetchOptions: { headers, redirect: "error" },
      plugins: [
        createMobileAuthCookieSyncPlugin({
          cookieKey,
          storage,
          cookieStorage: { getItem: adapter.getItem, setItem: adapter.setItemAsync },
        }),
        expoClient({
          scheme: "folo-selfhost-qa",
          cookiePrefix: "folo-selfhost.",
          storagePrefix,
          storage,
        }),
      ],
    })
  }
  const first = newAuthClient()
  const login = await first.$fetch("/sign-in/email", { method: "POST", body: { password } })
  assert.ok(login.data?.user)
  const restored = newAuthClient()
  const session = await restored.getSession()
  assert.ok(session.data?.user?.email === email)
  const cookie = await restored.getCookie()
  assert.ok(cookie.includes("folo-selfhost.session_token="))
  const client = () =>
    new FollowClient({ baseURL: origin, credentials: "omit", headers: { ...headers, cookie } })
  console.log("PASS Expo client recreation with simulated platform storage")
  assert.equal((await client().api.auth.getSession()).user.email, email)
  const sdk = client()
  const { api } = sdk
  assert.equal((await api.subscriptions.get()).data.length, 1)
  const list = await api.entries.list({ read: false })
  const id = list.data[0].entries.id
  assert.match((await api.entries.get({ id })).data.entries.content, /Rendered fixture paragraph/)
  console.log("PASS SDK session, subscriptions, list and article")
  const summary = (language, target = "content") => api.ai.summary({ id, language, target })
  assert.equal((await summary("zh-CN")).data, summaryText)
  assert.equal((await api.ai.summary({ id })).data, summaryText)
  assert.equal((await summary("zh-CN", "readabilityContent")).data, summaryText)
  assert.equal(summaryCalls, 1)
  assert.equal((await summary("fr-FR")).data, summaryText)
  assert.equal((await summary("fr")).data, summaryText)
  assert.equal(summaryCalls, 2)
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: [`--ignore-certificate-errors-spki-list=${pin}`],
  })
  const page = await browser.newPage({ userAgent: "Android Mobile" })
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  await page.goto(`${origin}/login`)
  await page.locator("#password").fill(password)
  await page.getByRole("button", { name: "进入阅读器" }).click()
  await expect(page.locator("#list .item:not(.seen)")).toContainText("Isolated article")
  const webSummary = await page.request.post(`${origin}/local/ai`, {
    headers: { origin },
    data: { id, action: "summary", language: "zh-CN" },
  })
  assert.deepEqual(await webSummary.json(), { text: summaryText, cached: true })
  assert.equal(summaryCalls, 2)
  console.log("PASS native SDK summary, language isolation and web cache reuse")
  const settings = "/local/ai-languages"
  const change = (action, language) =>
    sdk.request(settings, {
      method: "PATCH",
      body: { action, language },
    })
  const languages = await sdk.request(settings)
  assert.equal(Object.keys(languages.languages).length, 15)
  assert.deepEqual(languages.preferences, { summary: "", translation: "" })
  await change("summary", "fr")
  await change("translation", "ja")
  const webSettings = await page.request.get(origin + settings)
  assert.deepEqual((await webSettings.json()).preferences, { summary: "fr", translation: "ja" })
  const translate = async (language) =>
    (
      await sdk.request("/ai/translation", {
        method: "POST",
        body: { id, language },
      })
    ).data
  const japanese = await translate("ja")
  assert.equal(japanese.title, "Translated heading ja")
  assert.match(
    japanese.html,
    /Rendered fixture paragraph<span lang="ja" dir="auto">Translated body ja<\/span>/,
  )
  const webTranslation = await page.request.post(`${origin}/local/ai`, {
    headers: { origin },
    data: { id, action: "translation", language: "ja" },
  })
  const { cached, title, html } = await webTranslation.json()
  assert.ok(cached)
  assert.deepEqual({ title, html }, japanese)
  assert.match((await translate("ar")).html, /lang="ar" dir="auto">Translated body ar/)
  assert.deepEqual(await translate("ja"), japanese)
  assert.equal(translationCalls, 2)
  assert.equal(summaryCalls, 2)
  await page.request.patch(origin + settings, {
    headers: { origin },
    data: { action: "summary", language: "" },
  })
  assert.deepEqual((await sdk.request(settings)).preferences, { summary: "", translation: "ja" })
  assert.deepEqual(await change("translation", ""), languages)
  console.log("PASS independent language settings, translated title, aligned body and web cache")
  await api.reads.markAsRead({ entryIds: [id] })
  await page.reload()
  await expect(page.locator("#list .item.seen")).toContainText("Isolated article")
  const end = await restored.signOut()
  assert.ok(!end.error)
  assert.ok(!(await newAuthClient().getCookie()).includes("folo-selfhost.session_token="))
  const stale = await fetch(`${origin}/better-auth/get-session`, {
    headers: { ...headers, cookie },
  })
  assert.equal(stale.status, 401)
  await page.reload()
  await expect(page.locator("#list .item.seen")).toContainText("Isolated article")
  console.log("PASS browser read state survived native logout")
  if (process.argv.includes("--device")) {
    const { exerciseDevice } = await import("./android-device.mjs")
    store.db.prepare("UPDATE articles SET seen = 0").run()
    await page.reload()
    await expect(page.locator("#list .item:not(.seen)")).toContainText("Isolated article")
    await exerciseDevice({ server, origin, crt, password, page })
  }
} finally {
  hooks.deregister()
  await browser?.close()
  server?.closeAllConnections()
  server?.close()
  store.db.close()
  rmSync(dir, { recursive: true, force: true })
}
