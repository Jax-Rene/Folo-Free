import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, randomUUID, X509Certificate } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:https"
import { tmpdir } from "node:os"
import { setDefaultCACertificates } from "node:tls"

import { FollowClient } from "@follow-app/client-sdk"
import { chromium, expect } from "@playwright/test"
import { join } from "pathe"

import { createApp } from "../server.ts"
import { Store } from "../store.ts"

// The SDK talks to the same disposable HTTPS server as a real browser. No device is implied.
const dir = mkdtempSync(join(tmpdir(), "reader-https-"))
const password = randomUUID()
const email = `${randomUUID()}@example.org`
const rss =
  "<rss version='2.0'><channel><title>Fixture</title><link>https://example.org</link><item><guid>fixture-one</guid><title>Isolated article</title><description>Isolated reader body.</description><link>https://example.org/article</link></item></channel></rss>"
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
  const app = createApp(store, { password, email, origin, nativeReader: true })
  server.on("request", (req, res) => app.emit("request", req, res))
  await store.subscribe({
    url: "https://example.org/fixture.xml",
    title: "Fixture reader",
    category: "",
  })
  const headers = {
    "x-folo-native": "android-reader-v1",
    "expo-origin": "folo-selfhost-qa://",
    "content-type": "application/json",
  }
  const auth = await fetch(`${origin  }/better-auth/sign-in/email`, {
    method: "POST",
    headers,
    body: JSON.stringify({ email, password }),
  })
  assert.equal(auth.status, 200)
  headers.cookie = auth.headers.get("set-cookie").split(";")[0]
  const client = () => new FollowClient({ baseURL: origin, credentials: "omit", headers }).api
  assert.equal((await client().auth.getSession()).user.email, email)
  const api = client()
  assert.equal((await api.subscriptions.get()).data.length, 1)
  const list = await api.entries.list({ read: false })
  const id = list.data[0].entries.id
  assert.match((await api.entries.get({ id })).data.entries.content, /Isolated reader body/)
  console.log("PASS SDK session, subscriptions, list and article")
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: [`--ignore-certificate-errors-spki-list=${  pin}`],
  })
  const page = await browser.newPage({ userAgent: "Android Mobile" })
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  await page.goto(`${origin  }/login`)
  await page.locator("#password").fill(password)
  await page.getByRole("button", { name: "进入阅读器" }).click()
  await expect(page.locator("#list .item:not(.seen)")).toContainText("Isolated article")
  await api.reads.markAsRead({ entryIds: [id] })
  await page.reload()
  await expect(page.locator("#list .item.seen")).toContainText("Isolated article")
  const end = await fetch(`${origin  }/better-auth/sign-out`, { method: "POST", headers })
  assert.equal(end.status, 200)
  assert.equal((await fetch(`${origin  }/better-auth/get-session`, { headers })).status, 401)
  await page.reload()
  await expect(page.locator("#list .item.seen")).toContainText("Isolated article")
  console.log("PASS browser read state survived native logout")
} finally {
  await browser?.close()
  server?.closeAllConnections()
  server?.close()
  store.db.close()
  rmSync(dir, { recursive: true, force: true })
}
