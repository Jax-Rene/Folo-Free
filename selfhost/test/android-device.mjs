import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"

import { expect } from "@playwright/test"
import { join } from "pathe"

export async function exerciseDevice({ server, origin, crt, password, page }) {
  assert.equal(process.env.GITHUB_ACTIONS, "true")
  assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted")
  assert.equal(process.env.ANDROID_SERIAL, "emulator-5554")
  const adb = (...args) => execFileSync("adb", args, { encoding: "utf8" }).trim()
  assert.equal(adb("shell", "getprop", "ro.kernel.qemu"), "1")
  const hash = execFileSync("openssl", ["x509", "-subject_hash_old", "-noout", "-in", crt], {
    encoding: "utf8",
  }).trim()
  assert.match(hash, /^[a-f0-9]{8}$/)
  // The emulator is destroyed after the check. Only the public certificate leaves the runner.
  const path = `/system/etc/security/cacerts/${hash}.0`
  adb("push", crt, path)
  adb("shell", "chmod", "644", path)
  adb("shell", "restorecon", path)
  const port = `tcp:${new URL(origin).port}`
  adb("reverse", port, port)

  let signedOut = false
  let marked = false
  let loaded = false
  let session = ""
  const routes = new Set([
    "GET /better-auth/get-session",
    "POST /better-auth/sign-in/email",
    "POST /better-auth/sign-out",
    "GET /subscriptions",
    "GET /entries",
    "POST /entries",
    "POST /entries/stream",
    "GET /ai/summary",
    "GET /local/ai-languages",
    "GET /local/android-update",
    "PATCH /local/ai-languages",
    "POST /ai/translation",
    "POST /reads",
  ])
  const observed = new Set()
  server.on("request", (req, res) => {
    if (req.headers["x-folo-native"] !== "android-reader-v1") return
    const route = `${req.method} ${new URL(req.url, origin).pathname.replace(/\/$/, "")}`
    res.once("finish", () => {
      const event = `${route} ${res.statusCode}`
      if (routes.has(route) && !observed.has(event)) {
        console.log("Android", event)
        observed.add(event)
      }
      if (res.statusCode !== 200) return
      if (route === "GET /better-auth/get-session") session = req.headers.cookie
      if (route === "POST /entries" || route === "POST /entries/stream") loaded = true
      if (route === "POST /reads") marked = true
      if (route === "POST /better-auth/sign-out") signedOut = true
    })
  })

  const ui = spawn("python3", [join(import.meta.dirname, "android-ui.py")], {
    stdio: ["pipe", "inherit", "inherit"],
  })
  ui.stdin.end(`${JSON.stringify({ origin, password })}\n`)
  const [exit] = await once(ui, "close")
  if (marked) {
    await page.reload()
    await expect(page.locator("#list .item.seen")).toContainText("Isolated article")
    console.log("PASS Android mark-as-read visible in browser")
  }
  assert.ok(session && loaded && marked && signedOut, "Missing Android reader requests")
  assert.ok(observed.has("GET /ai/summary 200"), "Missing successful Android summary request")
  assert.ok(observed.has("GET /local/android-update 200"), "Missing authenticated update check")
  for (const route of [
    "GET /local/ai-languages",
    "PATCH /local/ai-languages",
    "POST /ai/translation",
  ]) {
    assert.ok(observed.has(`${route} 200`), `Missing successful Android request: ${route}`)
  }
  const settings = await page.request.get(`${origin}/local/ai-languages`)
  assert.deepEqual((await settings.json()).preferences, { summary: "ja", translation: "zh-CN" })
  console.log("PASS Android translation preference visible in browser")
  const response = await fetch(`${origin}/better-auth/get-session`, {
    headers: {
      "x-folo-native": "android-reader-v1",
      "expo-origin": "folo-selfhost-qa://",
      cookie: session,
    },
  })
  assert.equal(response.status, 401)
  console.log("PASS Android session revoked, browser still signed in")
  assert.equal(exit, 0)
}
