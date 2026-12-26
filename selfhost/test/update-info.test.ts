import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:https"
import { tmpdir } from "node:os"
import { test } from "node:test"
import { setDefaultCACertificates } from "node:tls"

import { join } from "pathe"

import { compareSemver, createGitHubReleaseChecker, parseGitHubRelease } from "../github-release.ts"
import { createApp } from "../server.ts"
import { Store } from "../store.ts"

test("compareSemver compares numeric semantic versions", () => {
  assert.equal(compareSemver("1.10.0", "1.2.0"), 1)
  assert.equal(compareSemver("v1.0.3", "1.0.3"), 0)
  assert.equal(compareSemver("0.6.8", "v1.0.3"), -1)
  assert.equal(compareSemver("invalid", "1.0.0"), 0)
})

test("parseGitHubRelease validates tag, repo URLs, and platform assets", () => {
  const repo = "Jax-Rene/Folo-Free"
  const parsed = parseGitHubRelease(
    {
      tag_name: "v1.2.0",
      name: "Folo Free v1.2.0",
      html_url: "https://github.com/Jax-Rene/Folo-Free/releases/tag/v1.2.0",
      published_at: "2026-12-26T00:00:00Z",
      body: "Bug fixes and auto-update support.",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: "Folo-Free-Android.apk",
          size: 30_000,
          browser_download_url:
            "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.2.0/Folo-Free-Android.apk",
        },
        {
          name: "Folo-Free-macOS.zip",
          size: 1_800_000,
          browser_download_url:
            "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.2.0/Folo-Free-macOS.zip",
        },
        {
          name: "evil.apk",
          size: 100,
          browser_download_url: "https://evil.example/evil.apk",
        },
      ],
    },
    repo,
  )
  assert.ok(parsed)
  assert.equal(parsed.tag, "v1.2.0")
  assert.equal(parsed.version, "1.2.0")
  assert.equal(parsed.assets.android?.name, "Folo-Free-Android.apk")
  assert.equal(parsed.assets.macos?.name, "Folo-Free-macOS.zip")

  // Reject drafts, prereleases, and mismatched repo URLs.
  assert.equal(
    parseGitHubRelease(
      {
        tag_name: "v1.2.0",
        html_url: "https://github.com/Jax-Rene/Folo-Free/releases/tag/v1.2.0",
        draft: true,
      },
      repo,
    ),
    null,
  )
  assert.equal(
    parseGitHubRelease(
      {
        tag_name: "v1.2.0",
        html_url: "https://github.com/other/repo/releases/tag/v1.2.0",
      },
      repo,
    ),
    null,
  )
})

test("createGitHubReleaseChecker caches responses, throttles force refresh, and keeps fallback on error", async () => {
  let calls = 0
  let clock = 1_000_000
  let failNext = false
  const checker = createGitHubReleaseChecker("Jax-Rene/Folo-Free", {
    now: () => clock,
    ttlMs: 15 * 60_000,
    errorTtlMs: 3 * 60_000,
    minForceIntervalMs: 60_000,
    fetchImpl: async () => {
      calls++
      if (failNext) return new Response("rate limited", { status: 403 })
      return Response.json({
        tag_name: calls === 1 ? "v1.0.3" : "v1.0.4",
        name: calls === 1 ? "Folo Free v1.0.3" : "Folo Free v1.0.4",
        html_url: `https://github.com/Jax-Rene/Folo-Free/releases/tag/v1.0.${calls === 1 ? 3 : 4}`,
        assets: [],
      })
    },
  })

  const first = await checker()
  assert.equal(first?.version, "1.0.3")
  assert.equal(calls, 1)

  // Cached within TTL and throttled within minForceIntervalMs.
  clock += 10_000
  assert.equal((await checker())?.version, "1.0.3")
  assert.equal((await checker({ force: true }))?.version, "1.0.3")
  assert.equal(calls, 1)

  // Force refresh after minForceIntervalMs fetches updated release.
  clock += 60_000
  assert.equal((await checker({ force: true }))?.version, "1.0.4")
  assert.equal(calls, 2)

  // Transient error preserves last known release instead of failing.
  failNext = true
  clock += 20 * 60_000
  assert.equal((await checker())?.version, "1.0.4")
  assert.equal(calls, 3)
})

test("GET /local/update-info enforces auth and returns both selfhost android and GitHub release info", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "folo-update-info-"))
  const key = join(dir, "key.pem")
  const cert = join(dir, "cert.pem")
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
      cert,
    ],
    { stdio: "ignore" },
  )
  setDefaultCACertificates([readFileSync(cert, "utf8")])

  const store = new Store(":memory:", async () => {
    throw new Error("no feed fetch")
  })
  const password = randomUUID()
  const bytes = Buffer.from("signed-android-apk")
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  const androidManifest = {
    packageName: "dev.jaxrene.folo.selfhost.reader",
    versionCode: 6,
    versionName: "0.6.9",
    sha256,
    size: bytes.length,
  }
  writeFileSync(join(dir, "latest.json"), JSON.stringify(androidManifest))

  let lastForce = false
  const githubFixture = {
    tag: "v1.2.0",
    version: "1.2.0",
    name: "Folo Free v1.2.0",
    url: "https://github.com/Jax-Rene/Folo-Free/releases/tag/v1.2.0",
    publishedAt: "2026-12-26T00:00:00Z",
    notes: "Dual-source update check",
    assets: {
      macos: {
        name: "Folo-Free-macOS.zip",
        size: 1_800_000,
        url: "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.2.0/Folo-Free-macOS.zip",
      },
    },
  }

  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as { port: number }).port
  const base = `https://127.0.0.1:${port}`
  const app = createApp(store, {
    password,
    origin: base,
    nativeReader: true,
    androidUpdateDir: dir,
    githubRelease: async ({ force = false } = {}) => {
      lastForce = force
      return githubFixture
    },
  })
  server.on("request", (req, res) => app.emit("request", req, res))
  t.after(() => {
    server.close()
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const qa = { "x-folo-native": "android-reader-v1", "expo-origin": "folo-selfhost-qa://" }
  // Anonymous requests are rejected.
  assert.equal((await fetch(`${base}/local/update-info`)).status, 401)
  assert.equal((await fetch(`${base}/local/update-info`, { headers: qa })).status, 401)

  // Web/macOS session receives github release (android signed channel stays native-only).
  const webLogin = await fetch(`${base}/better-auth/sign-in/email`, {
    method: "POST",
    headers: { origin: base, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  })
  assert.equal(webLogin.status, 200)
  const webCookie = webLogin.headers.get("set-cookie")!.split(";")[0]!
  const webUpdateRes = await fetch(`${base}/local/update-info?force=1`, {
    headers: { origin: base, cookie: webCookie },
  })
  assert.equal(webUpdateRes.status, 200)
  assert.equal(lastForce, true)
  assert.deepEqual(await webUpdateRes.json(), { android: null, github: githubFixture })

  // Native Android session receives both signed android manifest and github release.
  const nativeLogin = await fetch(`${base}/better-auth/sign-in/email`, {
    method: "POST",
    headers: { ...qa, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  })
  assert.equal(nativeLogin.status, 200)
  const nativeCookie = nativeLogin.headers.get("set-cookie")!.split(";")[0]!
  const nativeUpdateRes = await fetch(`${base}/local/update-info`, {
    headers: { ...qa, cookie: nativeCookie },
  })
  assert.equal(nativeUpdateRes.status, 200)
  assert.equal(lastForce, false)
  assert.deepEqual(await nativeUpdateRes.json(), {
    android: androidManifest,
    github: githubFixture,
  })
})
