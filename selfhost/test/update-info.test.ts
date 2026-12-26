import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:https"
import { tmpdir } from "node:os"
import { test } from "node:test"
import { setDefaultCACertificates } from "node:tls"

import { join } from "pathe"

import type { GitHubReleaseInfo } from "../github-release.ts"
import {
  compareSemver,
  createGitHubReleaseChecker,
  isNativeReaderGitHubRelease,
  parseGitHubRelease,
} from "../github-release.ts"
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

test("parseGitHubRelease prioritizes exact native reader APKs without fuzzy matching", () => {
  const repo = "Jax-Rene/Folo-Free"
  const buildRaw = (
    assets: Array<{ name: string; size: number; browser_download_url: string }>,
  ) => ({
    tag_name: "v1.2.0",
    name: "Folo Free v1.2.0",
    html_url: "https://github.com/Jax-Rene/Folo-Free/releases/tag/v1.2.0",
    published_at: "2026-12-26T00:00:00Z",
    body: "Multi-asset release.",
    draft: false,
    prerelease: false,
    assets,
  })

  // Exact Folo-Free-Reader.apk takes priority over Folo-Free-Android.apk while preserving macOS.
  const bothApks = parseGitHubRelease(
    buildRaw([
      {
        name: "Folo-Free-Android.apk",
        size: 30_000,
        browser_download_url:
          "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.2.0/Folo-Free-Android.apk",
      },
      {
        name: "Folo-Free-Reader.apk",
        size: 40_000,
        browser_download_url:
          "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.2.0/Folo-Free-Reader.apk",
      },
      {
        name: "Folo-Free-macOS.zip",
        size: 1_800_000,
        browser_download_url:
          "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.2.0/Folo-Free-macOS.zip",
      },
    ]),
    repo,
  )
  assert.ok(bothApks)
  assert.equal(bothApks.assets.android?.name, "Folo-Free-Reader.apk")
  assert.equal(bothApks.assets.macos?.name, "Folo-Free-macOS.zip")
  assert.equal(isNativeReaderGitHubRelease(bothApks), true)

  // Explicit package-id filename is also prioritized over public Android APK.
  const packageIdApk = parseGitHubRelease(
    buildRaw([
      {
        name: "Folo-Free-Android.apk",
        size: 30_000,
        browser_download_url:
          "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.2.0/Folo-Free-Android.apk",
      },
      {
        name: "dev.jaxrene.folo.selfhost.reader.apk",
        size: 41_000,
        browser_download_url:
          "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.2.0/dev.jaxrene.folo.selfhost.reader.apk",
      },
    ]),
    repo,
  )
  assert.ok(packageIdApk)
  assert.equal(packageIdApk.assets.android?.name, "dev.jaxrene.folo.selfhost.reader.apk")
  assert.equal(isNativeReaderGitHubRelease(packageIdApk), true)

  // Fuzzy reader names and mismatched URL tails must not override the public Android APK.
  const fuzzyAndMismatched = parseGitHubRelease(
    buildRaw([
      {
        name: "Folo-Free-Reader-beta.apk",
        size: 35_000,
        browser_download_url:
          "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.2.0/Folo-Free-Reader-beta.apk",
      },
      {
        name: "Folo-Free-Reader.apk",
        size: 36_000,
        browser_download_url:
          "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.2.0/Folo-Free-Android.apk",
      },
      {
        name: "Folo-Free-Android.apk",
        size: 30_000,
        browser_download_url:
          "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.2.0/Folo-Free-Android.apk",
      },
    ]),
    repo,
  )
  assert.ok(fuzzyAndMismatched)
  assert.equal(fuzzyAndMismatched.assets.android?.name, "Folo-Free-Android.apk")
  assert.equal(isNativeReaderGitHubRelease(fuzzyAndMismatched), false)

  // Version/tag mismatch is rejected even with an exact filename.
  assert.equal(
    isNativeReaderGitHubRelease({
      ...bothApks,
      version: "1.2.1",
    }),
    false,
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
  const macosOnlyFixture: GitHubReleaseInfo = {
    tag: "v1.2.0",
    version: "1.2.0",
    name: "Folo Free v1.2.0",
    url: "https://github.com/Jax-Rene/Folo-Free/releases/tag/v1.2.0",
    publishedAt: "2026-12-26T00:00:00Z",
    notes: "Desktop-only release",
    assets: {
      macos: {
        name: "Folo-Free-macOS.zip",
        size: 1_800_000,
        url: "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.2.0/Folo-Free-macOS.zip",
      },
    },
  }
  const publicAndroidFixture: GitHubReleaseInfo = {
    ...macosOnlyFixture,
    tag: "v1.1.2",
    version: "1.1.2",
    name: "Folo Free v1.1.2",
    url: "https://github.com/Jax-Rene/Folo-Free/releases/tag/v1.1.2",
    assets: {
      android: {
        name: "Folo-Free-Android.apk",
        size: 30_000,
        url: "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.1.2/Folo-Free-Android.apk",
      },
      macos: {
        name: "Folo-Free-macOS.zip",
        size: 1_800_000,
        url: "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.1.2/Folo-Free-macOS.zip",
      },
    },
  }
  const nativeReaderFixture: GitHubReleaseInfo = {
    ...macosOnlyFixture,
    assets: {
      android: {
        name: "Folo-Free-Reader.apk",
        size: 40_000,
        url: "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.2.0/Folo-Free-Reader.apk",
      },
      macos: macosOnlyFixture.assets.macos,
    },
  }
  let currentGitHubFixture: GitHubReleaseInfo | null = macosOnlyFixture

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
      return currentGitHubFixture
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

  // Web/macOS session receives desktop-only github release (android signed channel stays native-only).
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
  assert.deepEqual(await webUpdateRes.json(), { android: null, github: macosOnlyFixture })

  // Native Android session keeps signed android manifest and hides desktop-only GitHub releases.
  const nativeLogin = await fetch(`${base}/better-auth/sign-in/email`, {
    method: "POST",
    headers: { ...qa, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  })
  assert.equal(nativeLogin.status, 200)
  const nativeCookie = nativeLogin.headers.get("set-cookie")!.split(";")[0]!
  const nativeMacOnlyRes = await fetch(`${base}/local/update-info`, {
    headers: { ...qa, cookie: nativeCookie },
  })
  assert.equal(nativeMacOnlyRes.status, 200)
  assert.equal(lastForce, false)
  assert.deepEqual(await nativeMacOnlyRes.json(), {
    android: androidManifest,
    github: null,
  })

  // Public Android APK remains visible to web/macOS but is hidden from native Android.
  currentGitHubFixture = publicAndroidFixture
  const webPublicRes = await fetch(`${base}/local/update-info`, {
    headers: { origin: base, cookie: webCookie },
  })
  assert.equal(webPublicRes.status, 200)
  assert.deepEqual(await webPublicRes.json(), { android: null, github: publicAndroidFixture })
  const nativePublicRes = await fetch(`${base}/local/update-info`, {
    headers: { ...qa, cookie: nativeCookie },
  })
  assert.equal(nativePublicRes.status, 200)
  assert.deepEqual(await nativePublicRes.json(), { android: androidManifest, github: null })

  // Valid native reader GitHub release is returned alongside the signed android manifest.
  currentGitHubFixture = nativeReaderFixture
  const nativeReaderRes = await fetch(`${base}/local/update-info`, {
    headers: { ...qa, cookie: nativeCookie },
  })
  assert.equal(nativeReaderRes.status, 200)
  assert.deepEqual(await nativeReaderRes.json(), {
    android: androidManifest,
    github: nativeReaderFixture,
  })

  // Mismatched download URL tail is rejected for native Android while signed channel stays intact.
  currentGitHubFixture = {
    ...nativeReaderFixture,
    assets: {
      android: {
        name: "Folo-Free-Reader.apk",
        size: 40_000,
        url: "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.2.0/Folo-Free-Android.apk",
      },
    },
  }
  const nativeMismatchedRes = await fetch(`${base}/local/update-info`, {
    headers: { ...qa, cookie: nativeCookie },
  })
  assert.equal(nativeMismatchedRes.status, 200)
  assert.deepEqual(await nativeMismatchedRes.json(), { android: androidManifest, github: null })
})
