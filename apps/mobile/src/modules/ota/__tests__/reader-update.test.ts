import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  checkReaderUpdate,
  clearStagedReader,
  installStagedReader,
  resumeReaderUpdate,
  setReaderAutoUpdates,
} from "../reader-update"

const { app, alert, updates, storage, cookie, host } = vi.hoisted(() => ({
  app: { currentState: "active" },
  alert: vi.fn(),
  updates: {
    check: vi.fn(),
    canInstall: vi.fn(),
    install: vi.fn(),
    openSettings: vi.fn(),
  },
  storage: new Map<string, string>(),
  cookie: vi.fn(),
  host: "https://reader.example.org",
}))

vi.mock("expo", () => ({ requireOptionalNativeModule: () => updates }))
vi.mock("expo-application", () => ({ nativeApplicationVersion: "0.6.7" }))
vi.mock("i18next", () => ({ t: (key: string) => key }))
vi.mock("react-native", () => ({ Alert: { alert }, AppState: app }))
vi.mock("@/src/lib/selfhost-config", () => ({ selfhostQAOrigin: host }))
vi.mock("@/src/lib/auth", () => ({ getCookie: cookie }))
vi.mock("@/src/lib/kv", () => ({
  kv: {
    getSync: (key: string) => storage.get(key),
    setSync: (key: string, value: string) => storage.set(key, value),
  },
}))

const release = { status: "ready", code: 5, name: "0.6.8", size: 100_000_000 }
const session = `folo-selfhost.session_token=${"a".repeat(64)}`

describe("signed reader updates", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    clearStagedReader()
    storage.clear()
    app.currentState = "active"
    cookie.mockResolvedValue(`different=value; ${session}; another=value`)
    updates.check.mockResolvedValue(release)
    updates.canInstall.mockReturnValue(true)
  })

  it("uses only the reader cookie and waits for a background transition", async () => {
    await resumeReaderUpdate()
    expect(updates.check).toHaveBeenCalledWith(host, session, "auto")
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

  it("never downloads with a metered override without explicit action", async () => {
    updates.check.mockResolvedValue({ ...release, status: "wifi" })
    await checkReaderUpdate()
    expect(alert).not.toHaveBeenCalled()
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
})
