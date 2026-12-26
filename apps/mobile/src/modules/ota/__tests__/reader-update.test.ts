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
const githubRelease = {
  tag: "v1.0.4",
  version: "1.0.4",
  name: "Folo Free v1.0.4",
  url: "https://github.com/Jax-Rene/Folo-Free/releases/tag/v1.0.4",
  notes: "New release",
  assets: {
    android: {
      name: "Folo-Free-Android.apk",
      size: 50_000_000,
      url: "https://github.com/Jax-Rene/Folo-Free/releases/download/v1.0.4/Folo-Free-Android.apk",
    },
  },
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
  })

  it("refuses non-GitHub URLs when opening a GitHub release update", async () => {
    await openReaderUpdateUrl({
      source: "github",
      version: "1.0.4",
      tag: "v1.0.4",
      name: "Bad",
      url: "https://evil.example/payload.apk",
    })
    expect(openURL).not.toHaveBeenCalled()
  })
})
