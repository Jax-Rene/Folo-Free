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

// Use the rendered styles so selector specificity and dark-mode overrides
// are accounted for. Android draws the setup form with fixed ARGB colors.
function assertReadable(foreground, background, label) {
  const luminance = (channels) => {
    const [r, g, b] = channels.map((v) => {
      const x = v / 255
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const a = luminance(foreground)
  const b = luminance(background)
  const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  assert.ok(ratio >= 4.5, `${label}: ${ratio.toFixed(2)}`)
}

async function checkReaderColors(page, selectors) {
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme })
    for (const [selector, pseudo] of selectors) {
      const [fg, bg] = await page
        .locator(selector)
        .first()
        .evaluate((el, pseudo) => {
          const rgb = (color) => color.match(/\d+/g).slice(0, 3).map(Number)
          return [
            rgb(getComputedStyle(el, pseudo).color),
            rgb(getComputedStyle(el).backgroundColor),
          ]
        }, pseudo ?? null)
      assertReadable(fg, bg, [colorScheme, selector, pseudo].join(" "))
    }
  }
  await page.emulateMedia({ colorScheme: "light" })
}

function checkAndroidColors() {
  const java = readFileSync(
    join(import.meta.dirname, "../../apps/selfhost-android/ReaderActivity.java"),
    "utf8",
  )
  const rgb = (name) => {
    const match = java.match(new RegExp(`COLOR_${name} = 0xFF([0-9A-Fa-f]{6});`))
    assert.ok(match, `Missing setup color ${name}`)
    return match[1].match(/../g).map((x) => Number.parseInt(x, 16))
  }
  for (const mode of ["LIGHT", "DARK"]) {
    assertReadable([255, 255, 255], rgb(`${mode}_PRIMARY`), `${mode} button`)
    assertReadable(rgb(`${mode}_HINT`), rgb(`${mode}_PAPER`), `${mode} hint`)
  }
}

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
const secondRss =
  "<rss version='2.0'><channel><title>Second</title><link>https://example.org/two</link><item><guid>fixture-two</guid><title>Second article</title><description>Second fixture paragraph</description><link>https://example.org/article-two</link></item></channel></rss>"
const store = new Store(":memory:", async (url) => ({
  url,
  type: "text/xml",
  bytes: Buffer.from(url.endsWith("/second.xml") ? secondRss : rss),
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
  checkAndroidColors()
  await checkReaderColors(page, [[".primary"], ["#password", "::placeholder"]])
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
  // Verify WebView 101 sRGB typography fallback covers all light and dark prose tokens.
  const rendererCss = readFileSync(
    join(import.meta.dirname, "../../apps/mobile/web-app/html-renderer/src/index.css"),
    "utf8",
  )
  const fallbackMatch = rendererCss.match(
    /@supports\s+not\s*\(\s*color:\s*oklch\([^)]*\)\s*\)\s*\{([\s\S]*?)\n\}/,
  )
  assert.ok(fallbackMatch, "missing WebView 101 sRGB @supports fallback")
  const darkSplit = fallbackMatch[1].split(/@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)\s*\{/)
  assert.equal(darkSplit.length, 2, "expected light and dark sRGB fallback blocks")
  const requiredProseVars = [
    "--tw-prose-body",
    "--tw-prose-headings",
    "--tw-prose-bold",
    "--tw-prose-quotes",
    "--tw-prose-quote-borders",
    "--tw-prose-lead",
    "--tw-prose-links",
    "--tw-prose-code",
    "--tw-prose-pre-code",
    "--tw-prose-pre-bg",
    "--tw-prose-captions",
    "--tw-prose-counters",
    "--tw-prose-bullets",
    "--tw-prose-hr",
    "--tw-prose-th-borders",
    "--tw-prose-td-borders",
  ]
  for (const [mode, css] of [
    ["light", darkSplit[0]],
    ["dark", darkSplit[1]],
  ]) {
    const resolved = new Map()
    for (const name of requiredProseVars) {
      const match = css.match(new RegExp(`(?:^|[\\s{;])${name}\\s*:\\s*([^;]+);`))
      assert.ok(match, `missing ${mode} fallback for ${name}`)
      const value = match[1].trim()
      assert.match(value, /^#[0-9a-f]{3,8}$/i, `${mode} ${name} must be sRGB hex`)
      resolved.set(name, value.toLowerCase())
    }
    assert.notEqual(
      resolved.get("--tw-prose-pre-code"),
      resolved.get("--tw-prose-pre-bg"),
      `${mode} code block foreground and background must differ`,
    )
  }
  console.log("PASS WebView 101 sRGB typography fallback covers light and dark prose tokens")

  // Verify stale async mark/save/open settlements cannot pollute a newly opened article.
  const defer = () => {
    let resolve
    const promise = new Promise((r) => {
      resolve = r
    })
    return { promise, resolve }
  }
  const flushBrowser = () => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 20)))
  await store.subscribe({
    url: "https://example.org/second.xml",
    title: "Second reader",
    category: "",
  })
  store.db.prepare("UPDATE articles SET seen = 0").run()
  await page.goto(`${origin}/mobile`)
  await checkReaderColors(page, [[".cta"]])
  console.log("PASS light and dark reader contrast")
  const itemA = page.locator("#list .item", { hasText: "Isolated article" })
  const itemB = page.locator("#list .item", { hasText: "Second article" })
  await expect(page.locator("#list .item:not(.seen)")).toHaveCount(2)

  // 1) Stale auto-mark on open must not set error output or unlock #read on article B.
  const readAStarted = defer()
  const readARelease = defer()
  const readBStarted = defer()
  const readBRelease = defer()
  let postReadCount = 0
  const autoMarkRoute = async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    postReadCount++
    if (postReadCount === 1) {
      readAStarted.resolve()
      await readARelease.promise
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ message: "stale auto-mark boom" }),
      })
    }
    if (postReadCount === 2) {
      readBStarted.resolve()
      await readBRelease.promise
      return route.continue()
    }
    return route.fallback()
  }
  await page.route(`${origin}/reads`, autoMarkRoute)
  await itemA.click()
  await expect(page.locator("dialog h1")).toHaveText("Isolated article")
  await readAStarted.promise
  await expect(page.locator("#read")).toBeDisabled()
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  await itemB.click()
  await expect(page.locator("dialog h1")).toHaveText("Second article")
  await readBStarted.promise
  await expect(page.locator("#read")).toBeDisabled()
  const readAFailed = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/reads" &&
      res.request().method() === "POST" &&
      res.status() === 500,
  )
  readARelease.resolve()
  await readAFailed
  await flushBrowser()
  await expect(page.locator("dialog output")).toHaveText("")
  await expect(page.locator("#read")).toBeDisabled()
  readBRelease.resolve()
  await expect(page.locator("#read")).toBeEnabled()
  await expect(page.locator("#read")).toHaveText("标为未读")
  await expect(page.locator("dialog output")).toHaveText("")
  await page.unroute(`${origin}/reads`, autoMarkRoute)

  // 2) Stale #read toggle and #save must not leave A disabled, set A output, or unlock A #save.
  store.db.prepare("UPDATE articles SET seen = 1").run()
  const unreadBStarted = defer()
  const unreadBRelease = defer()
  const toggleRoute = async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    unreadBStarted.resolve()
    await unreadBRelease.promise
    return route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ message: "stale toggle boom" }),
    })
  }
  const saveBStarted = defer()
  const saveBRelease = defer()
  const saveAStarted = defer()
  const saveARelease = defer()
  let postCollectionCount = 0
  const saveRoute = async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    postCollectionCount++
    if (postCollectionCount === 1) {
      saveBStarted.resolve()
      await saveBRelease.promise
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ message: "stale save boom" }),
      })
    }
    if (postCollectionCount === 2) {
      saveAStarted.resolve()
      await saveARelease.promise
      return route.continue()
    }
    return route.fallback()
  }
  await page.route(`${origin}/reads`, toggleRoute)
  await page.route(`${origin}/collections`, saveRoute)
  await page.locator("#read").click()
  await unreadBStarted.promise
  await expect(page.locator("#read")).toBeDisabled()
  await page.locator("#save").click()
  await saveBStarted.promise
  await expect(page.locator("#save")).toBeDisabled()
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  await itemA.click()
  await expect(page.locator("dialog h1")).toHaveText("Isolated article")
  await expect(page.locator("#read")).toBeEnabled()
  await expect(page.locator("#save")).toBeEnabled()
  await page.locator("#save").click()
  await saveAStarted.promise
  await expect(page.locator("#save")).toBeDisabled()
  const unreadBFailed = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/reads" &&
      res.request().method() === "DELETE" &&
      res.status() === 500,
  )
  const saveBFailed = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/collections" &&
      res.request().method() === "POST" &&
      res.status() === 500,
  )
  unreadBRelease.resolve()
  saveBRelease.resolve()
  await Promise.all([unreadBFailed, saveBFailed])
  await flushBrowser()
  await expect(page.locator("dialog output")).toHaveText("")
  await expect(page.locator("#save")).toBeDisabled()
  await expect(page.locator("#read")).toBeEnabled()
  saveARelease.resolve()
  await expect(page.locator("#save")).toBeEnabled()
  await expect(page.locator("#save")).toHaveAttribute("aria-pressed", "true")
  await expect(page.locator("#save")).toContainText("已收藏")
  await expect(page.locator("dialog output")).toHaveText("")
  await page.unroute(`${origin}/reads`, toggleRoute)
  await page.unroute(`${origin}/collections`, saveRoute)

  // Current article failure still reports error and re-enables the button.
  const currentSaveFailRoute = async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    return route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ message: "current save fail" }),
    })
  }
  await page.route(`${origin}/collections`, currentSaveFailRoute)
  await page.locator("#save").click()
  await expect(page.locator("dialog output")).toContainText("current save fail")
  await expect(page.locator("dialog output")).toHaveClass(/error/)
  await expect(page.locator("#save")).toBeEnabled()
  await expect(page.locator("#save")).toHaveAttribute("aria-pressed", "true")
  await page.unroute(`${origin}/collections`, currentSaveFailRoute)
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()

  // 3) Stale /entries open failure must not overwrite article B output or list status.
  const entryAStarted = defer()
  const entryARelease = defer()
  let getEntryCount = 0
  const staleOpenRoute = async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    getEntryCount++
    if (getEntryCount === 1) {
      entryAStarted.resolve()
      await entryARelease.promise
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ message: "stale open boom" }),
      })
    }
    return route.continue()
  }
  await page.route(`${origin}/entries?*`, staleOpenRoute)
  await itemA.click()
  await entryAStarted.promise
  await itemB.click()
  await expect(page.locator("dialog h1")).toHaveText("Second article")
  const entryAFailed = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/entries" &&
      res.request().method() === "GET" &&
      res.status() === 500,
  )
  entryARelease.resolve()
  await entryAFailed
  await flushBrowser()
  await expect(page.locator("dialog output")).toHaveText("")
  await expect(page.locator("#status")).toHaveText("")
  await page.unroute(`${origin}/entries?*`, staleOpenRoute)
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  await expect(itemA).toBeEnabled()
  console.log("PASS stale async mark/save/open guards on mobile reader")

  // 4) Settling read/save mutations after closing or switching articles syncs the right list row.
  store.db.prepare("UPDATE articles SET seen = 0").run()
  await page.goto(`${origin}/mobile`)
  await expect(page.locator("#list .item:not(.seen)")).toHaveCount(2)

  // 4a) Close unread A before POST /reads settles and switch to B: A becomes seen, B stays untouched.
  const closeReadAStarted = defer()
  const closeReadARelease = defer()
  let closeReadCount = 0
  const closeReadRoute = async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    closeReadCount++
    if (closeReadCount === 1) {
      closeReadAStarted.resolve()
      await closeReadARelease.promise
      return route.continue()
    }
    return route.continue()
  }
  await page.route(`${origin}/reads`, closeReadRoute)
  await itemA.click()
  await expect(page.locator("dialog h1")).toHaveText("Isolated article")
  await closeReadAStarted.promise
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  await expect(itemA).not.toHaveClass(/seen/)
  await itemB.click()
  await expect(page.locator("dialog h1")).toHaveText("Second article")
  await expect(page.locator("#read")).toHaveText("标为未读")
  const readASettled = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/reads" &&
      res.request().method() === "POST" &&
      res.status() === 200,
  )
  closeReadARelease.resolve()
  await readASettled
  await flushBrowser()
  await expect(itemA).toHaveClass(/seen/)
  await expect(page.locator("dialog h1")).toHaveText("Second article")
  await expect(page.locator("#read")).toHaveText("标为未读")
  await expect(page.locator("dialog output")).toHaveText("")
  await page.unroute(`${origin}/reads`, closeReadRoute)
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  await expect(itemB).toHaveClass(/seen/)

  // 4b) Close before POST /collections settles updates badge; unsave in saved filter removes row.
  await expect(itemB).not.toContainText("已收藏")
  const closeSaveBStarted = defer()
  const closeSaveBRelease = defer()
  const closeSaveRoute = async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    closeSaveBStarted.resolve()
    await closeSaveBRelease.promise
    return route.continue()
  }
  await page.route(`${origin}/collections`, closeSaveRoute)
  await itemB.click()
  await expect(page.locator("dialog h1")).toHaveText("Second article")
  await page.locator("#save").click()
  await closeSaveBStarted.promise
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  await expect(itemB).not.toContainText("已收藏")
  const saveBSettled = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/collections" &&
      res.request().method() === "POST" &&
      res.status() === 200,
  )
  closeSaveBRelease.resolve()
  await saveBSettled
  await flushBrowser()
  await expect(itemB).toContainText("已收藏")
  await page.unroute(`${origin}/collections`, closeSaveRoute)

  await page.locator('[data-filter="saved"]').click()
  await expect(page.locator("#list .item")).toHaveCount(2)
  const closeUnsaveBStarted = defer()
  const closeUnsaveBRelease = defer()
  const closeUnsaveRoute = async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    closeUnsaveBStarted.resolve()
    await closeUnsaveBRelease.promise
    return route.continue()
  }
  await page.route(`${origin}/collections`, closeUnsaveRoute)
  await itemB.click()
  await expect(page.locator("dialog h1")).toHaveText("Second article")
  await page.locator("#save").click()
  await closeUnsaveBStarted.promise
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  await expect(itemB).toHaveCount(1)
  const unsaveBSettled = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/collections" &&
      res.request().method() === "DELETE" &&
      res.status() === 200,
  )
  closeUnsaveBRelease.resolve()
  await unsaveBSettled
  await flushBrowser()
  await expect(itemB).toHaveCount(0)
  await expect(itemA).toHaveCount(1)
  await page.unroute(`${origin}/collections`, closeUnsaveRoute)

  // 4c) Close before POST /reads settles in unread filter removes rows and shows empty state.
  store.db.prepare("UPDATE articles SET seen = 0").run()
  await page.locator('[data-filter="unread"]').click()
  await expect(page.locator("#list .item")).toHaveCount(2)
  const unreadFilterAStarted = defer()
  const unreadFilterARelease = defer()
  const unreadFilterBStarted = defer()
  const unreadFilterBRelease = defer()
  let unreadFilterReadCount = 0
  const unreadFilterReadRoute = async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    unreadFilterReadCount++
    if (unreadFilterReadCount === 1) {
      unreadFilterAStarted.resolve()
      await unreadFilterARelease.promise
      return route.continue()
    }
    if (unreadFilterReadCount === 2) {
      unreadFilterBStarted.resolve()
      await unreadFilterBRelease.promise
      return route.continue()
    }
    return route.continue()
  }
  await page.route(`${origin}/reads`, unreadFilterReadRoute)
  await itemA.click()
  await expect(page.locator("dialog h1")).toHaveText("Isolated article")
  await unreadFilterAStarted.promise
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  await expect(itemA).toHaveCount(1)
  const unreadASettled = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/reads" &&
      res.request().method() === "POST" &&
      res.status() === 200,
  )
  unreadFilterARelease.resolve()
  await unreadASettled
  await flushBrowser()
  await expect(itemA).toHaveCount(0)
  await expect(itemB).toHaveCount(1)

  await itemB.click()
  await expect(page.locator("dialog h1")).toHaveText("Second article")
  await unreadFilterBStarted.promise
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  await expect(itemB).toHaveCount(1)
  const unreadBSettled = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/reads" &&
      res.request().method() === "POST" &&
      res.status() === 200,
  )
  unreadFilterBRelease.resolve()
  await unreadBSettled
  await flushBrowser()
  await expect(page.locator("#list .item")).toHaveCount(0)
  await expect(page.locator("#status")).toHaveText("暂无文章")
  await page.unroute(`${origin}/reads`, unreadFilterReadRoute)

  // 4d) Late read settlement from open #1 must not overwrite a newer unread toggle on the same article.
  store.db.prepare("UPDATE articles SET seen = 0").run()
  await page.locator('[data-filter="all"]').click()
  await expect(page.locator("#list .item:not(.seen)")).toHaveCount(2)
  const lateReadStarted = defer()
  const lateReadRelease = defer()
  const lateReadRoute = async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    lateReadStarted.resolve()
    await lateReadRelease.promise
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ data: {} }),
    })
  }
  await page.route(`${origin}/reads`, lateReadRoute)
  await itemA.click()
  await expect(page.locator("dialog h1")).toHaveText("Isolated article")
  await lateReadStarted.promise
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  // Simulate the first POST /reads having committed on the server before reopen.
  store.db.prepare("UPDATE articles SET seen = 1").run()
  await itemA.click()
  await expect(page.locator("dialog h1")).toHaveText("Isolated article")
  await expect(page.locator("#read")).toHaveText("标为未读")
  await page.locator("#read").click()
  await expect(page.locator("#read")).toHaveText("标为已读")
  const lateReadSettled = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/reads" &&
      res.request().method() === "POST" &&
      res.status() === 200,
  )
  lateReadRelease.resolve()
  await lateReadSettled
  await flushBrowser()
  await expect(page.locator("#read")).toHaveText("标为已读")
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  await expect(itemA).not.toHaveClass(/seen/)
  await page.unroute(`${origin}/reads`, lateReadRoute)

  const holdNext = async (url, method, respond) => {
    const started = defer()
    const release = defer()
    let held = false
    const handler = async (route) => {
      if (held || route.request().method() !== method) return route.fallback()
      held = true
      let fetched
      if (respond === "fetch") {
        const res = await route.fetch()
        fetched = {
          status: res.status(),
          contentType: res.headers()["content-type"] || "application/json",
          body: await res.text(),
        }
      }
      started.resolve()
      await release.promise
      if (fetched) return route.fulfill(fetched)
      if (typeof respond === "function") return respond(route)
      return route.continue()
    }
    await page.route(url, handler)
    const pathname = new URL(url.replace(/\?\*$/, "")).pathname
    return {
      started: started.promise,
      release: async (status = 200) => {
        const settled = page.waitForResponse(
          (res) =>
            new URL(res.url()).pathname === pathname &&
            res.request().method() === method &&
            res.status() === status,
        )
        release.resolve()
        await settled
        await page.unroute(url, handler)
        await flushBrowser()
      },
    }
  }

  // 4e) Late save settlement from open #1 must not overwrite a newer unsave on the same article.
  await expect(itemA).toContainText("已收藏")
  await expect(itemB).not.toContainText("已收藏")
  const lateSave = await holdNext(`${origin}/collections`, "POST", "fetch")
  await itemB.click()
  await expect(page.locator("dialog h1")).toHaveText("Second article")
  await expect(page.locator("#save")).toHaveAttribute("aria-pressed", "false")
  await page.locator("#save").click()
  await lateSave.started
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  await expect(itemB).not.toContainText("已收藏")
  await itemB.click()
  await expect(page.locator("dialog h1")).toHaveText("Second article")
  await expect(page.locator("#save")).toHaveAttribute("aria-pressed", "true")
  await page.locator("#save").click()
  await expect(page.locator("#save")).toHaveAttribute("aria-pressed", "false")
  await expect(page.locator("#save")).toHaveText("☆ 收藏")
  await lateSave.release(200)
  await expect(page.locator("#save")).toHaveAttribute("aria-pressed", "false")
  await expect(page.locator("#save")).toHaveText("☆ 收藏")
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  await expect(itemB).not.toContainText("已收藏")
  await expect(itemA).toContainText("已收藏")
  await page.locator('[data-filter="saved"]').click()
  await expect(itemA).toHaveCount(1)
  await expect(itemB).toHaveCount(0)

  // 4f) Reopen failure hides stale filtered rows without affecting siblings or switched lists.
  const failJson = (message) => (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ message }),
    })

  // Unread filter: read settles while reopen is pending, then reopen fails -> hide A, keep B.
  store.db.prepare("UPDATE articles SET seen = 0").run()
  await page.locator('[data-filter="unread"]').click()
  await expect(page.locator("#list .item")).toHaveCount(2)
  const delayedReadA = await holdNext(`${origin}/reads`, "POST")
  await itemA.click()
  await expect(page.locator("dialog h1")).toHaveText("Isolated article")
  await delayedReadA.started
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  await expect(itemA).toHaveCount(1)
  const reopenFailA = await holdNext(`${origin}/entries?*`, "GET", failJson("reopen unread boom"))
  await itemA.click()
  await reopenFailA.started
  await expect(itemA).toBeDisabled()
  await delayedReadA.release(200)
  await expect(itemA).toHaveCount(1)
  await expect(itemA).toBeDisabled()
  await expect(itemA).toHaveClass(/seen/)
  await reopenFailA.release(500)
  await expect(itemA).toHaveCount(0)
  await expect(itemB).toHaveCount(1)
  await expect(itemB).toBeEnabled()
  await expect(itemB).not.toHaveClass(/seen/)
  await expect(page.locator("#status")).toContainText("reopen unread boom")

  // Switching to another list before a pending reopen fails must not affect the new list.
  const delayedReadB = await holdNext(`${origin}/reads`, "POST")
  await itemB.click()
  await expect(page.locator("dialog h1")).toHaveText("Second article")
  await delayedReadB.started
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  const staleReopenB = await holdNext(
    `${origin}/entries?*`,
    "GET",
    failJson("stale other list boom"),
  )
  await itemB.click()
  await staleReopenB.started
  await expect(itemB).toBeDisabled()
  await delayedReadB.release(200)
  await page.locator('[data-filter="all"]').click()
  await expect(page.locator("#list .item")).toHaveCount(2)
  await expect(page.locator("#status")).toHaveText("")
  await staleReopenB.release(500)
  await expect(page.locator("#list .item")).toHaveCount(2)
  await expect(itemA).toBeEnabled()
  await expect(itemB).toBeEnabled()
  await expect(page.locator("#status")).toHaveText("")

  // Saved filter: unsave settles while reopen is pending, then reopen fails -> hide A, reload empty.
  await page.locator('[data-filter="saved"]').click()
  await expect(page.locator("#list .item")).toHaveCount(1)
  const delayedUnsaveA = await holdNext(`${origin}/collections`, "DELETE")
  await itemA.click()
  await expect(page.locator("dialog h1")).toHaveText("Isolated article")
  await page.locator("#save").click()
  await delayedUnsaveA.started
  await page.locator("#back").click()
  await expect(page.locator("dialog")).toBeHidden()
  await expect(itemA).toHaveCount(1)
  const reopenFailSavedA = await holdNext(
    `${origin}/entries?*`,
    "GET",
    failJson("reopen saved boom"),
  )
  await itemA.click()
  await reopenFailSavedA.started
  await expect(itemA).toBeDisabled()
  await delayedUnsaveA.release(200)
  await expect(itemA).toHaveCount(1)
  await expect(itemA).toBeDisabled()
  await expect(itemA).not.toContainText("已收藏")
  await reopenFailSavedA.release(500)
  await expect(page.locator("#list .item")).toHaveCount(0)
  await expect(page.locator("#status")).toHaveText("暂无文章")
  await page.locator('[data-filter="all"]').click()
  await expect(page.locator("#list .item")).toHaveCount(2)
  console.log("PASS close/switch list sync and same-article mutation ordering on mobile reader")
} finally {
  hooks.deregister()
  await browser?.close()
  server?.closeAllConnections()
  server?.close()
  store.db.close()
  rmSync(dir, { recursive: true, force: true })
}
