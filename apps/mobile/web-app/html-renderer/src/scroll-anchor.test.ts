import { afterEach, describe, expect, test, vi } from "vitest"

import { ANCHOR_SELECTOR, captureScrollAnchor, computeScrollDelta } from "./scroll-anchor"

const makeRect = (top: number, height: number): DOMRect =>
  ({
    top,
    bottom: top + height,
    left: 0,
    right: 300,
    width: 300,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect

describe("scroll-anchor", () => {
  afterEach(() => {
    document.body.innerHTML = ""
    vi.restoreAllMocks()
  })

  test("returns null when viewportTop is non-positive or invalid", () => {
    document.body.innerHTML = "<article><p>First</p></article>"
    expect(captureScrollAnchor(0)).toBeNull()
    expect(captureScrollAnchor(-10)).toBeNull()
    expect(captureScrollAnchor(Number.NaN)).toBeNull()
  })

  test("picks the first visible block whose bottom is below viewportTop", () => {
    document.body.innerHTML = "<article><p>One</p><p>Two</p><p>Three</p></article>"
    const nodes = document.querySelectorAll(ANCHOR_SELECTOR)
    vi.spyOn(nodes[0]!, "getBoundingClientRect").mockReturnValue(makeRect(0, 100))
    vi.spyOn(nodes[1]!, "getBoundingClientRect").mockReturnValue(makeRect(110, 80))
    vi.spyOn(nodes[2]!, "getBoundingClientRect").mockReturnValue(makeRect(200, 80))

    expect(captureScrollAnchor(105)).toEqual({ index: 1, top: 110 })
  })

  test("computes scroll delta when content above grows and ignores sub-2px noise", () => {
    document.body.innerHTML = "<article><p>One</p><p>Two</p></article>"
    const nodes = document.querySelectorAll(ANCHOR_SELECTOR)
    const rectSpy = vi.spyOn(nodes[1]!, "getBoundingClientRect")

    rectSpy.mockReturnValue(makeRect(152, 80))
    expect(computeScrollDelta({ index: 1, top: 110 })).toBe(42)

    rectSpy.mockReturnValue(makeRect(111, 80))
    expect(computeScrollDelta({ index: 1, top: 110 })).toBe(0)
  })

  test("returns 0 when anchor is null or index is out of range", () => {
    document.body.innerHTML = "<article><p>One</p></article>"
    expect(computeScrollDelta(null)).toBe(0)
    expect(computeScrollDelta({ index: 99, top: 100 })).toBe(0)
  })
})
