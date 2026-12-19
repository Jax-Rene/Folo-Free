import type { ContentWidth } from "@follow/shared/settings/interface"
import { describe, expect, test } from "vitest"

import {
  getReadableContentHorizontalPaddingClassName,
  getReadableContentMaxWidthClassName,
  readableContentMaxWidthClassName,
  readableContentMaxWidthClassNameMap,
} from "./ui"

describe("readable content width helpers", () => {
  test("returns expected max-width class for each preset", () => {
    expect(getReadableContentMaxWidthClassName("default")).toBe(readableContentMaxWidthClassName)
    expect(getReadableContentMaxWidthClassName("medium")).toBe(
      readableContentMaxWidthClassNameMap.medium,
    )
    expect(getReadableContentMaxWidthClassName("wide")).toBe(
      readableContentMaxWidthClassNameMap.wide,
    )
    expect(getReadableContentMaxWidthClassName("full")).toBe(
      readableContentMaxWidthClassNameMap.full,
    )
  })

  test("falls back to default max-width class for undefined or unknown values", () => {
    expect(getReadableContentMaxWidthClassName()).toBe(readableContentMaxWidthClassName)
    expect(getReadableContentMaxWidthClassName("unknown" as unknown as ContentWidth)).toBe(
      readableContentMaxWidthClassName,
    )
  })

  test("preserves print max-width across all presets", () => {
    for (const className of Object.values(readableContentMaxWidthClassNameMap)) {
      expect(className).toContain("print:max-w-[calc(100vw-2rem)]")
    }
  })

  test("adds extra horizontal padding on wide containers only for full width", () => {
    expect(getReadableContentHorizontalPaddingClassName("full")).toBe("px-4 @[770px]:px-14")
    expect(getReadableContentHorizontalPaddingClassName("default")).toBe("px-4")
    expect(getReadableContentHorizontalPaddingClassName("medium")).toBe("px-4")
    expect(getReadableContentHorizontalPaddingClassName("wide")).toBe("px-4")
    expect(getReadableContentHorizontalPaddingClassName()).toBe("px-4")
  })
})
