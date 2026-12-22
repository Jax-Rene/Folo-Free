import { describe, expect, it } from "vitest"

import {
  getChunkStartForRatio,
  getPendingChunksForScroll,
  getPrefetchChunkStart,
} from "./selfhost-translation"

describe("selfhost-translation chunk helpers", () => {
  it("maps scroll ratio to aligned chunk starts", () => {
    expect(getChunkStartForRatio(0, 20, 6)).toBe(0)
    expect(getChunkStartForRatio(0.3, 20, 6)).toBe(6)
    expect(getChunkStartForRatio(0.95, 20, 6)).toBe(18)
    expect(getChunkStartForRatio(1.2, 20, 6)).toBe(18)
    expect(getChunkStartForRatio(-0.5, 20, 6)).toBe(0)
    expect(getChunkStartForRatio(0.5, 0, 6)).toBe(0)
  })

  it("picks sequential prefetch chunk or falls back to nextStart", () => {
    expect(getPrefetchChunkStart(0, 20, 6, 6)).toBe(6)
    expect(getPrefetchChunkStart(12, 20, 18, 6)).toBe(18)
    expect(getPrefetchChunkStart(18, 20, 2, 6)).toBe(0)
    expect(getPrefetchChunkStart(18, 20, null, 6)).toBeNull()
  })

  it("returns pending visible and prefetch chunks without duplicating completed or in-flight ones", () => {
    expect(getPendingChunksForScroll(0.3, 20, new Set([0]), new Set([6]), 6)).toEqual({
      visible: null,
      prefetch: 12,
    })
    expect(getPendingChunksForScroll(0.3, 20, new Set([0, 12]), new Set(), 6)).toEqual({
      visible: 6,
      prefetch: null,
    })
    expect(getPendingChunksForScroll(0.95, 20, new Set([18]), new Set(), 6)).toEqual({
      visible: null,
      prefetch: null,
    })
  })
})
