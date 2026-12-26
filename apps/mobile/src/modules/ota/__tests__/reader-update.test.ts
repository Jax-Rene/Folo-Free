import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  checkReaderUpdate,
  clearStagedReader,
  compareReaderVersions,
  getReaderUpdateState,
  installStagedReader,
  openReaderUpdateUrl,
  resumeReaderUpdate,
  setReaderAutoUpdates,
} from "../reader-update"

const { app, alert, openURL, updates, storage, cookie, host, qaFetch } = vi.hoisted(() => ({
  app: { currentState: "active" },
  alert: vi.fn(),
  openURL: vi.fn(),
  updates: {
    check: vi.fn(),
    canInstall: vi.fn(),
    install: vi.fn(),
    openSettings: vi.fn(),
  },
  storage: new Map<string, string>(),
  cookie: vi.fn(),
  host: "https://reader.example.org",
  qaFetch: vi.fn(),
}))

vi.mock("expo", () => ({ requireOptionalNativeModule: () => updates }))
vi.mock("expo-application", () => ({ nativeApplicationVersion: "0.6.7" }))
vi.mock("i18next", () => ({ t: (key: string) => key }))
vi.mock("react-native", () => ({ Alert: { alert }, AppState: app, Linking: { openURL } }))
vi.mock("@/src/lib/selfhost-config", () => ({ selfhostQAOrigin: host }))
vi.mock("@/src/lib/selfhost-qa", () => ({ selfhostQAFetch: qaFetch }))
vi.mock("@/src/lib/auth", () => ({ getCookie: cookie }))
vi.mock("@/src/lib/kv", () => ({
  kv: {
    getSync: (key: string) => storage.get(key),
    setSync: (key: string, value: string) => storage.set(key, value),
  },
}))

const release = { status: "ready", code: 5, name: "0.6.8", size: 100_000_000 }
const session = `folo-selfhost.session_token=${"a".repeat(64)}`
const makeGitHubRelease = (
  options: {
    tag?: string
    version?: string
    url?: string
    assetName?: string | null
    assetUrl?: string
    macosOnly?: boolean
  } = {},
) => {
  const tag = options.tag ?? "v1.0.4"
  const version = options.version ?? "1.0.4"
  const assetName = options.assetName === undefined ? "Folo-Free-Reader.apk" : options.assetName
  const assets = options.macosOnly
    ? {
        macos: {
          name: "Folo-Free-macOS.zip",
          size: 1_800_000,
          url: `https://github.com/Jax-Rene/Folo-Free/releases/download/${tag}/Folo-Free-macOS.zip`,
        },
      }
    : assetName
      ? {
          android: {
            name: assetName,
            size: 50_000_000,
            url:
              options.assetUrl ??
              `https://github.com/Jax-Rene/Folo-Free/releases/download/${tag}/${assetName}`,
          },
        }
      : {}
  return {
    tag,
    version,
    name: `Folo Free ${tag}`,
    url: options.url ?? `https://github.com/Jax-Rene/Folo-Free/releases/tag/${tag}`,
    notes: "New release",
    assets,
  }
}

describe("signed reader updates", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    clearStagedReader()
    storage.clear()
    app.currentState = "active"
    cookie.mockResolvedValue(`different=value; ${session}; another=value`)
    updates.check.mockResolvedValue(release)
    updates.canInstall.mockReturnValue(true)
    qaFetch.mockResolvedValue(
      new Response(JSON.stringify({ android: null, github: null }), { status: 200 }),
    )
  })

  it("compares semantic versions numerically", () => {
    expect(compareReaderVersions("1.10.0", "1.2.0")).toBe(1)
    expect(compareReaderVersions("v1.0.3", "1.0.3")).toBe(0)
    expect(compareReaderVersions("0.6.8", "v1.0.3")).toBe(-1)
  })

  it("uses only the reader cookie and waits for a background transition", async () => {
    await resumeReaderUpdate()
    expect(updates.check).toHaveBeenCalledWith(host, session, "auto")
    expect(getReaderUpdateState().available).toEqual({
      source: "selfhost",
      version: release.name,
      code: release.code,
      size: release.size,
      status: "ready",
    })
    await installStagedReader()
    expect(updates.install).not.toHaveBeenCalled()
    app.currentState = "background"
    await installStagedReader()
    await installStagedReader()
    expect(updates.install).toHaveBeenCalledExactlyOnceWith(release.code, true)
    expect(alert).not.toHaveBeenCalled()
  })

  it("handles background checks without UI and skips signed-out sessions", async () => {
    app.currentState = "background"
    cookie.mockResolvedValueOnce("")
    await checkReaderUpdate()
    expect(updates.check).not.toHaveBeenCalled()
    await checkReaderUpdate()
    expect(updates.install).toHaveBeenCalledExactlyOnceWith(release.code, true)
    updates.check.mockResolvedValueOnce({ ...release, status: "permission" })
    await checkReaderUpdate()
    expect(alert).not.toHaveBeenCalled()
  })

  it("respects opt-out, including an already downloaded package", async () => {
    await checkReaderUpdate()
    setReaderAutoUpdates(false)
    app.currentState = "background"
    await installStagedReader()
    await checkReaderUpdate()
    expect(updates.check).toHaveBeenCalledTimes(1)
    expect(updates.install).not.toHaveBeenCalled()
    app.currentState = "active"
    await checkReaderUpdate("manual")
    expect(alert).toHaveBeenCalledOnce()
  })

  it("prompts once for the per-app permission and waits for it to be granted", async () => {
    updates.canInstall.mockReturnValue(false)
    updates.check.mockResolvedValue({ ...release, status: "permission" })
    await checkReaderUpdate()
    await checkReaderUpdate()
    expect(alert).toHaveBeenCalledTimes(1)
    alert.mock.calls[0]![2][1].onPress()
    expect(updates.openSettings).toHaveBeenCalledOnce()
    await resumeReaderUpdate()
    expect(updates.install).not.toHaveBeenCalled()
    await checkReaderUpdate("manual")
    alert.mock.calls[1]![2][1].onPress()
    updates.canInstall.mockReturnValue(true)
    await resumeReaderUpdate()
    expect(updates.install).toHaveBeenCalledExactlyOnceWith(release.code, false)
  })

  it("uses confirmation instead of retrying a rejected silent install", async () => {
    updates.check.mockResolvedValue({ ...release, status: "confirm" })
    await checkReaderUpdate()
    await checkReaderUpdate()
    expect(updates.install).not.toHaveBeenCalled()
    expect(alert).toHaveBeenCalledOnce()
    alert.mock.calls[0]![2][1].onPress()
    expect(updates.install).toHaveBeenCalledExactlyOnceWith(release.code, false)
  })

  it("does not interrupt the reader when the first automatic update gets permission", async () => {
    updates.check.mockResolvedValueOnce({ ...release, status: "permission" })
    await checkReaderUpdate()
    alert.mock.calls[0]![2][1].onPress()
    await resumeReaderUpdate()
    expect(updates.install).not.toHaveBeenCalled()
    app.currentState = "background"
    await installStagedReader()
    expect(updates.install).toHaveBeenCalledExactlyOnceWith(release.code, true)
  })

  it("discards a download that finishes after the reader signs out", async () => {
    updates.check.mockImplementationOnce(async () => {
      clearStagedReader()
      return release
    })
    app.currentState = "background"
    await checkReaderUpdate()
    expect(updates.install).not.toHaveBeenCalled()
  })

  it("never downloads with a metered override without explicit action, while surfacing badge state", async () => {
    updates.check.mockResolvedValue({ ...release, status: "wifi" })
    await checkReaderUpdate()
    expect(alert).not.toHaveBeenCalled()
    expect(getReaderUpdateState().available?.source).toBe("selfhost")
    await checkReaderUpdate("manual")
    expect(updates.check).not.toHaveBeenCalledWith(host, session, "metered")
    alert.mock.calls[0]![2][1].onPress()
    await vi.waitFor(() => expect(updates.check).toHaveBeenCalledWith(host, session, "metered"))
  })

  it("keeps failed or up-to-date automatic checks quiet", async () => {
    updates.check
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValue({ status: "current" })
    await checkReaderUpdate()
    await checkReaderUpdate()
    expect(alert).not.toHaveBeenCalled()
    await checkReaderUpdate("manual")
    expect(alert).toHaveBeenCalledExactlyOnceWith("Folo Free", "update.reader.current")
    expect(updates.install).not.toHaveBeenCalled()
  })

  it("falls back to GitHub Releases when signed directory has no newer APK and prompts once per tag", async () => {
    const githubRelease = makeGitHubRelease()
    updates.check.mockResolvedValue({ status: "current" })
    qaFetch.mockImplementation(
      async () =>
        new Response(JSON.stringify({ android: null, github: githubRelease }), { status: 200 }),
    )

    await checkReaderUpdate()
    expect(qaFetch).toHaveBeenCalledWith(`${host}/local/update-info`, {
      headers: { cookie: session },
    })
    expect(getReaderUpdateState().available).toMatchObject({
      source: "github",
      tag: "v1.0.4",
      version: "1.0.4",
    })
    expect(alert).toHaveBeenCalledTimes(1)
    expect(alert.mock.calls[0]![0]).toBe("Folo Free v1.0.4")
    expect(updates.install).not.toHaveBeenCalled()

    // Automatic repeat check for same tag does not re-prompt.
    await checkReaderUpdate()
    expect(alert).toHaveBeenCalledTimes(1)

    // Manual check forces refresh and opens release page on confirm.
    await checkReaderUpdate("manual")
    expect(qaFetch).toHaveBeenLastCalledWith(`${host}/local/update-info?force=1`, {
      headers: { cookie: session },
    })
    expect(alert).toHaveBeenCalledTimes(2)
    alert.mock.calls[1]![2][1].onPress()
    expect(openURL).toHaveBeenCalledWith(githubRelease.url)
    expect(updates.install).not.toHaveBeenCalled()
  })

  it("accepts the explicit package-id native reader APK filename on GitHub Releases", async () => {
    const githubRelease = makeGitHubRelease({
      tag: "v1.1.2",
      version: "1.1.2",
      assetName: "dev.jaxrene.folo.selfhost.reader.apk",
    })
    updates.check.mockResolvedValue({ status: "current" })
    qaFetch.mockResolvedValue(
      new Response(JSON.stringify({ android: null, github: githubRelease }), { status: 200 }),
    )

    await checkReaderUpdate()
    expect(getReaderUpdateState().available).toMatchObject({
      source: "github",
      tag: "v1.1.2",
      version: "1.1.2",
      url: githubRelease.url,
    })
    expect(alert).toHaveBeenCalledTimes(1)
  })

  it("ignores public Android APK and desktop-only GitHub releases without misleading prompts", async () => {
    updates.check.mockResolvedValue({ status: "current" })

    // Public APK from an older server must not trigger a reader update prompt.
    const publicRelease = makeGitHubRelease({
      tag: "v1.1.2",
      version: "1.1.2",
      assetName: "Folo-Free-Android.apk",
    })
    qaFetch.mockImplementation(
      async () =>
        new Response(JSON.stringify({ android: null, github: publicRelease }), { status: 200 }),
    )
    await checkReaderUpdate()
    expect(getReaderUpdateState().available).toBeNull()
    expect(alert).not.toHaveBeenCalled()
    await checkReaderUpdate("manual")
    expect(getReaderUpdateState().available).toBeNull()
    expect(alert).toHaveBeenCalledExactlyOnceWith("Folo Free", "update.reader.current")

    // Desktop-only release with no Android APK must also be ignored.
    alert.mockClear()
    clearStagedReader()
    const macosOnlyRelease = makeGitHubRelease({
      tag: "v1.1.3",
      version: "1.1.3",
      macosOnly: true,
    })
    qaFetch.mockImplementation(
      async () =>
        new Response(JSON.stringify({ android: null, github: macosOnlyRelease }), { status: 200 }),
    )
    await checkReaderUpdate()
    expect(getReaderUpdateState().available).toBeNull()
    expect(alert).not.toHaveBeenCalled()
  })

  it("ignores GitHub releases with fuzzy names, mismatched download URLs, or mismatched version semantics", async () => {
    updates.check.mockResolvedValue({ status: "current" })
    const invalidReleases = [
      makeGitHubRelease({ assetName: "Folo-Free-Reader-beta.apk" }),
      makeGitHubRelease({
        assetName: "Folo-Free-Reader.apk",
        assetUrl:
          "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.0.4/Folo-Free-Android.apk",
      }),
      makeGitHubRelease({
        tag: "v1.0.4",
        version: "1.0.4",
        assetName: "Folo-Free-Reader.apk",
        assetUrl:
          "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.0.3/Folo-Free-Reader.apk",
      }),
      makeGitHubRelease({
        tag: "v1.0.4",
        version: "1.0.5",
        assetName: "Folo-Free-Reader.apk",
      }),
    ]

    for (const invalid of invalidReleases) {
      clearStagedReader()
      qaFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ android: null, github: invalid }), { status: 200 }),
      )
      await checkReaderUpdate()
      expect(getReaderUpdateState().available).toBeNull()
      expect(alert).not.toHaveBeenCalled()
    }
  })

  it("refuses non-GitHub and non-release-page URLs when opening a GitHub release update", async () => {
    await openReaderUpdateUrl({
      source: "github",
      version: "1.0.4",
      tag: "v1.0.4",
      name: "Bad",
      url: "https://evil.example/payload.apk",
      downloadUrl:
        "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.0.4/Folo-Free-Reader.apk",
    })
    await openReaderUpdateUrl({
      source: "github",
      version: "1.0.4",
      tag: "v1.0.4",
      name: "Direct APK",
      url: "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.0.4/Folo-Free-Reader.apk",
    })
    expect(openURL).not.toHaveBeenCalled()
  })
})
