import { beforeEach, describe, expect, it, vi } from "vitest"

import { buildSelfhostTempMediaFilename } from "./selfhost-media"

type MockFileInfo = {
  exists: boolean
  isDirectory: boolean
  uri: string
}

const mocks = vi.hoisted(() => ({
  isSelfhostQA: true,
  cacheDirectory: "file:///data/user/0/dev.jaxrene.folo.selfhost.reader/cache/" as string | null,
  getInfoAsync: vi.fn<(uri: string) => Promise<MockFileInfo>>(),
  readDirectoryAsync: vi.fn<(uri: string) => Promise<string[]>>(),
  deleteAsync: vi.fn<(uri: string, options?: { idempotent?: boolean }) => Promise<void>>(),
}))

vi.mock("./selfhost-config", () => ({
  get isSelfhostQA() {
    return mocks.isSelfhostQA
  },
}))

vi.mock("expo-file-system/legacy", () => ({
  get cacheDirectory() {
    return mocks.cacheDirectory
  },
  getInfoAsync: mocks.getInfoAsync,
  readDirectoryAsync: mocks.readDirectoryAsync,
  deleteAsync: mocks.deleteAsync,
}))

const CACHE_BASE = "file:///data/user/0/dev.jaxrene.folo.selfhost.reader/cache"

const loadCleanupModule = async () => {
  vi.resetModules()
  return import("./selfhost-media-cache-cleanup")
}

describe("selfhost-media-cache-cleanup", () => {
  beforeEach(() => {
    mocks.isSelfhostQA = true
    mocks.cacheDirectory = `${CACHE_BASE}/`
    mocks.getInfoAsync.mockReset()
    mocks.readDirectoryAsync.mockReset()
    mocks.deleteAsync.mockReset().mockResolvedValue(undefined)
  })

  it("matches only generated flat selfhost-media photo filenames", async () => {
    const { isSelfhostTempMediaFilename } = await loadCleanupModule()

    for (const ext of ["png", "jpg", "webp", "avif", "gif"]) {
      const generated = buildSelfhostTempMediaFilename(
        `https://reader.example.org/media/photo.${ext}`,
        ext,
        "1712345678901-ab12cd34",
      )
      expect(isSelfhostTempMediaFilename(generated)).toBe(true)
    }

    for (const rejected of [
      "image.png",
      "avatar-123.jpg",
      "selfhost-media-onlystem.png",
      "selfhost-media-.png",
      "selfhost-media-pic-.png",
      "selfhost-media-pic-123.svg",
      "selfhost-media-pic-123.txt",
      "selfhost-media-pic-123.jpeg",
      "selfhost-media-pic-123.png.tmp",
      "subdir/selfhost-media-pic-123.png",
      "../selfhost-media-pic-123.png",
    ]) {
      expect(isSelfhostTempMediaFilename(rejected)).toBe(false)
    }
  })

  it("removes only orphaned flat generated photo files and preserves subdirs and other files", async () => {
    const entries = [
      "selfhost-media-photo-1712345678901-ab12cd34.png",
      "selfhost-media-cover-1712345678902-ef56gh78.webp",
      "selfhost-media-subdir-1712345678903-ij90kl12.jpg",
      "selfhost-media-report-1712345678904-mn34op56.pdf",
      "generic-image.png",
      "ExpoImageCache",
    ]
    mocks.getInfoAsync.mockImplementation(async (uri) => {
      if (uri === `${CACHE_BASE}/`) {
        return { exists: true, isDirectory: true, uri: CACHE_BASE }
      }
      if (uri.endsWith("selfhost-media-subdir-1712345678903-ij90kl12.jpg")) {
        return { exists: true, isDirectory: true, uri }
      }
      return { exists: true, isDirectory: false, uri }
    })
    mocks.readDirectoryAsync.mockResolvedValue(entries)

    const { ensureSelfhostTempMediaStartupCleanup } = await loadCleanupModule()
    await ensureSelfhostTempMediaStartupCleanup()

    expect(mocks.deleteAsync).toHaveBeenCalledTimes(2)
    expect(mocks.deleteAsync).toHaveBeenNthCalledWith(
      1,
      `${CACHE_BASE}/selfhost-media-photo-1712345678901-ab12cd34.png`,
      { idempotent: true },
    )
    expect(mocks.deleteAsync).toHaveBeenNthCalledWith(
      2,
      `${CACHE_BASE}/selfhost-media-cover-1712345678902-ef56gh78.webp`,
      { idempotent: true },
    )
  })

  it("does nothing outside selfhost QA mode or when cacheDirectory is missing", async () => {
    mocks.isSelfhostQA = false
    const nonQa = await loadCleanupModule()
    await nonQa.ensureSelfhostTempMediaStartupCleanup()
    await nonQa.cleanupSelfhostTempMediaFiles()
    expect(mocks.getInfoAsync).not.toHaveBeenCalled()
    expect(mocks.readDirectoryAsync).not.toHaveBeenCalled()
    expect(mocks.deleteAsync).not.toHaveBeenCalled()

    mocks.isSelfhostQA = true
    mocks.cacheDirectory = null
    const noCache = await loadCleanupModule()
    await noCache.ensureSelfhostTempMediaStartupCleanup()
    expect(mocks.getInfoAsync).not.toHaveBeenCalled()
    expect(mocks.deleteAsync).not.toHaveBeenCalled()
  })

  it("reuses a single startup cleanup promise and blocks fresh protected writes until finished", async () => {
    const events: string[] = []
    let releaseRead!: (entries: string[]) => void

    mocks.getInfoAsync.mockImplementation(async (uri) => ({
      exists: true,
      isDirectory: uri === `${CACHE_BASE}/`,
      uri: uri.replace(/\/+$/, ""),
    }))
    mocks.readDirectoryAsync.mockImplementation(
      () =>
        new Promise<string[]>((resolve) => {
          releaseRead = resolve
        }),
    )
    mocks.deleteAsync.mockImplementation(async (uri) => {
      events.push(`delete:${uri.split("/").pop()}`)
    })

    const { ensureSelfhostTempMediaStartupCleanup, markSelfhostTempMediaActive } =
      await loadCleanupModule()

    const first = ensureSelfhostTempMediaStartupCleanup()
    const second = ensureSelfhostTempMediaStartupCleanup()
    expect(second).toBe(first)

    const freshWrite = (async () => {
      await ensureSelfhostTempMediaStartupCleanup()
      markSelfhostTempMediaActive("selfhost-media-fresh-1712345679000-new12345.png")
      events.push("write:selfhost-media-fresh-1712345679000-new12345.png")
    })()

    // Flush microtasks so getInfoAsync resolves and readDirectoryAsync is awaiting.
    await Promise.resolve()
    await Promise.resolve()
    expect(events).toEqual([])

    releaseRead(["selfhost-media-stale-1712345678000-old12345.png"])
    await Promise.all([first, freshWrite])

    expect(mocks.readDirectoryAsync).toHaveBeenCalledTimes(1)
    expect(events).toEqual([
      "delete:selfhost-media-stale-1712345678000-old12345.png",
      "write:selfhost-media-fresh-1712345679000-new12345.png",
    ])
  })

  it("never deletes an active share during sign-out cleanup and removes it once unmarked", async () => {
    const activeFile = "selfhost-media-active-1712345678999-live1234.png"
    const orphanFile = "selfhost-media-orphan-1712345678001-dead5678.jpg"

    mocks.getInfoAsync.mockImplementation(async (uri) => ({
      exists: true,
      isDirectory: uri === `${CACHE_BASE}/`,
      uri: uri.replace(/\/+$/, ""),
    }))
    mocks.readDirectoryAsync.mockResolvedValue([activeFile, orphanFile])

    const {
      cleanupSelfhostTempMediaFiles,
      markSelfhostTempMediaActive,
      unmarkSelfhostTempMediaActive,
    } = await loadCleanupModule()

    markSelfhostTempMediaActive(activeFile)
    await cleanupSelfhostTempMediaFiles()

    expect(mocks.deleteAsync).toHaveBeenCalledTimes(1)
    expect(mocks.deleteAsync).toHaveBeenCalledWith(`${CACHE_BASE}/${orphanFile}`, {
      idempotent: true,
    })

    // Once unmarked (for example if a prior delete failed), a subsequent sweep can remove it.
    mocks.deleteAsync.mockClear()
    mocks.readDirectoryAsync.mockResolvedValue([activeFile])
    unmarkSelfhostTempMediaActive(`${CACHE_BASE}/${activeFile}`)
    await cleanupSelfhostTempMediaFiles()

    expect(mocks.deleteAsync).toHaveBeenCalledTimes(1)
    expect(mocks.deleteAsync).toHaveBeenCalledWith(`${CACHE_BASE}/${activeFile}`, {
      idempotent: true,
    })
  })

  it("swallows filesystem errors silently without throwing or logging private paths", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {})

    try {
      const failingFile = "selfhost-media-fail-1712345678001-aaaa1111.png"
      const succeedingFile = "selfhost-media-ok-1712345678002-bbbb2222.png"

      mocks.getInfoAsync.mockImplementation(async (uri) => ({
        exists: true,
        isDirectory: uri === `${CACHE_BASE}/`,
        uri: uri.replace(/\/+$/, ""),
      }))
      mocks.readDirectoryAsync.mockResolvedValueOnce([failingFile, succeedingFile])
      mocks.deleteAsync.mockImplementation(async (uri) => {
        if (uri.endsWith(failingFile)) {
          throw new Error("EACCES")
        }
      })

      const { cleanupSelfhostTempMediaFiles } = await loadCleanupModule()
      await expect(cleanupSelfhostTempMediaFiles()).resolves.toBeUndefined()
      expect(mocks.deleteAsync).toHaveBeenCalledTimes(2)

      mocks.readDirectoryAsync.mockRejectedValueOnce(new Error("read failed"))
      await expect(cleanupSelfhostTempMediaFiles()).resolves.toBeUndefined()

      expect(warnSpy).not.toHaveBeenCalled()
      expect(errorSpy).not.toHaveBeenCalled()
      expect(logSpy).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
      errorSpy.mockRestore()
      logSpy.mockRestore()
    }
  })
})
