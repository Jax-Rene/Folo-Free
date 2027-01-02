import { describe, expect, it, vi } from "vitest"

import { translateArticle } from "./selfhost-translation"

function range(translatedCount: number, nextStart: number | null, total = 186) {
  return {
    title: "Title",
    html: `Translated ${translatedCount}`,
    translatedCount,
    total,
    done: translatedCount === total,
    nextStart,
  }
}

describe("self-hosted article translation", () => {
  it("finishes a long article without a scroll event or concurrent requests", async () => {
    const calls: number[] = []
    const publish = vi.fn()
    await translateArticle(
      new AbortController().signal,
      async (start, count) => {
        expect(count).toBe(6)
        expect(publish).toHaveBeenCalledTimes(calls.length)
        calls.push(start)
        const end = start + count
        return range(end, end < 186 ? end : null)
      },
      publish,
    )
    expect(calls).toEqual(Array.from({ length: 31 }, (_, index) => index * 6))
    expect(publish).toHaveBeenLastCalledWith(range(186, null))
  })

  it("skips cached blocks and fills a gap at its exact offset", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(range(180, 37))
      .mockResolvedValueOnce(range(186, null))
    await translateArticle(new AbortController().signal, request, vi.fn())
    expect(request.mock.calls).toEqual([
      [0, 6],
      [37, 6],
    ])
  })

  it("stops immediately on a complete cache hit", async () => {
    const request = vi.fn().mockResolvedValue(range(186, null))
    const publish = vi.fn()
    await translateArticle(new AbortController().signal, request, publish)
    expect(request).toHaveBeenCalledOnce()
    expect(publish).toHaveBeenCalledWith(range(186, null))
  })

  it("rejects a completion flag when untranslated paragraphs remain", async () => {
    const request = vi.fn().mockResolvedValue({ ...range(12, null), done: true })
    const publish = vi.fn()
    await expect(translateArticle(new AbortController().signal, request, publish)).rejects.toThrow(
      "Invalid translation progress",
    )
    expect(publish).not.toHaveBeenCalled()
  })

  it("ignores a late response after closing or switching articles", async () => {
    const controller = new AbortController()
    const publish = vi.fn()
    const request = vi.fn(async (start: number) => {
      if (start === 6) controller.abort()
      return range(start + 6, start + 6)
    })
    await translateArticle(controller.signal, request, publish)
    expect(request).toHaveBeenCalledTimes(2)
    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledWith(range(6, 6))
  })

  it("surfaces later errors and resumes using the cached progress on retry", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(range(12, 12))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(range(180, 180))
      .mockResolvedValueOnce(range(186, null))
    const publish = vi.fn()
    const run = () => translateArticle(new AbortController().signal, request, publish)
    await expect(run()).rejects.toThrow("offline")
    expect(publish).toHaveBeenLastCalledWith(range(12, 12))
    await run()
    expect(request.mock.calls).toEqual([
      [0, 6],
      [12, 6],
      [0, 6],
      [180, 6],
    ])
    expect(publish).toHaveBeenLastCalledWith(range(186, null))
  })

  it("rejects a stalled response before it can replace the last valid translation", async () => {
    const request = vi.fn().mockResolvedValueOnce(range(6, 6)).mockResolvedValue(range(6, 12))
    const publish = vi.fn()
    await expect(translateArticle(new AbortController().signal, request, publish)).rejects.toThrow(
      "Invalid translation progress",
    )
    expect(request).toHaveBeenCalledTimes(2)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it.each([0, 3, null, -1, 186, 6.5])("rejects a bad nextStart of %s", async (nextStart) => {
    const request = vi.fn().mockResolvedValue(range(6, nextStart))
    await expect(translateArticle(new AbortController().signal, request, vi.fn())).rejects.toThrow(
      "Invalid next translation range",
    )
    expect(request).toHaveBeenCalledOnce()
  })

  it("allows the legacy full-article response in a single call", async () => {
    const entry = { title: "Title", html: "Complete" }
    const request = vi.fn().mockResolvedValue(entry)
    const publish = vi.fn()
    await translateArticle(new AbortController().signal, request, publish)
    expect(request).toHaveBeenCalledOnce()
    expect(publish).toHaveBeenCalledWith(entry)
  })
})
