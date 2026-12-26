import { describe, expect, it } from "vitest"

import { getEntryMetaTextClasses, getUserAvatarInitialsPresentation } from "./selfhost-legibility"

const srgbToLinear = (channel: number) => {
  const normalized = channel / 255
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
}

const relativeLuminance = (hex: string) => {
  const clean = hex.replace("#", "")
  const r = Number.parseInt(clean.slice(0, 2), 16)
  const g = Number.parseInt(clean.slice(2, 4), 16)
  const b = Number.parseInt(clean.slice(4, 6), 16)
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b)
}

const contrastRatio = (hexA: string, hexB: string) => {
  const lumA = relativeLuminance(hexA)
  const lumB = relativeLuminance(hexB)
  const lighter = Math.max(lumA, lumB)
  const darker = Math.min(lumA, lumB)
  return (lighter + 0.05) / (darker + 0.05)
}

const extractThemeHexPair = (className: string, prefix: "text" | "bg") => {
  const lightMatch = className.match(
    new RegExp(`(?:^|\\s)${prefix}-\\[(#[0-9a-fA-F]{6})\\](?:\\s|$)`),
  )
  const darkMatch = className.match(
    new RegExp(`(?:^|\\s)dark:${prefix}-\\[(#[0-9a-fA-F]{6})\\](?:\\s|$)`),
  )
  expect(lightMatch?.[1]).toBeDefined()
  expect(darkMatch?.[1]).toBeDefined()
  return {
    light: lightMatch![1]!,
    dark: darkMatch![1]!,
  }
}

describe("getEntryMetaTextClasses", () => {
  it("preserves exact upstream semantic tokens when selfhostQA is false", () => {
    expect(getEntryMetaTextClasses(false)).toEqual({
      secondary: "text-secondary-label",
      tertiary: "text-tertiary-label",
    })
  })

  it("meets WCAG AA 4.5:1 contrast across light/dark surfaces while keeping title > secondary > tertiary hierarchy", () => {
    const classes = getEntryMetaTextClasses(true)
    const secondary = extractThemeHexPair(classes.secondary, "text")
    const tertiary = extractThemeHexPair(classes.tertiary, "text")

    for (const bg of ["#ffffff", "#f2f2f7"]) {
      expect(contrastRatio(secondary.light, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(tertiary.light, bg)).toBeGreaterThanOrEqual(4.5)
    }

    for (const bg of ["#000000", "#1c1c1e", "#2c2c2e"]) {
      expect(contrastRatio(secondary.dark, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(tertiary.dark, bg)).toBeGreaterThanOrEqual(4.5)
    }

    // Light mode: Title (#000000) darkest, then secondary, then tertiary, then background (#ffffff).
    expect(relativeLuminance("#000000")).toBeLessThan(relativeLuminance(secondary.light))
    expect(relativeLuminance(secondary.light)).toBeLessThan(relativeLuminance(tertiary.light))
    expect(relativeLuminance(tertiary.light)).toBeLessThan(relativeLuminance("#ffffff"))

    // Dark mode: Title (#ffffff) brightest, then secondary, then tertiary, then background (#000000).
    expect(relativeLuminance("#ffffff")).toBeGreaterThan(relativeLuminance(secondary.dark))
    expect(relativeLuminance(secondary.dark)).toBeGreaterThan(relativeLuminance(tertiary.dark))
    expect(relativeLuminance(tertiary.dark)).toBeGreaterThan(relativeLuminance("#000000"))
  })
})

describe("getUserAvatarInitialsPresentation", () => {
  it("keeps upstream initials behavior unchanged when selfhostQA is false", () => {
    expect(getUserAvatarInitialsPresentation("Local", 24, false)).toEqual({
      text: "Lo",
      containerClassName: "bg-tertiary-system-fill",
      textClassName: "text-secondary-label",
      textStyle: {
        fontSize: 8,
      },
    })
  })

  it("renders a legible, non-truncating single initial on 24dp header avatars in selfhostQA mode", () => {
    const presentation = getUserAvatarInitialsPresentation(" Local ", 24, true)
    expect(presentation.text).toBe("L")
    expect(presentation.textStyle.fontSize).toBe(12)
    expect(presentation.textStyle.lineHeight).toBeLessThanOrEqual(24)
    expect(presentation.textStyle.includeFontPadding).toBe(false)
    expect(presentation.textStyle.textAlignVertical).toBe("center")

    const bg = extractThemeHexPair(presentation.containerClassName, "bg")
    const fg = extractThemeHexPair(presentation.textClassName, "text")
    expect(contrastRatio(fg.light, bg.light)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(fg.dark, bg.dark)).toBeGreaterThanOrEqual(4.5)
  })

  it("handles CJK and emoji safely without splitting surrogate pairs or overflowing the circular bounds", () => {
    expect(getUserAvatarInitialsPresentation("本地阅读", 24, true).text).toBe("本")
    expect(getUserAvatarInitialsPresentation("🔥Reader", 24, true).text).toBe("🔥")
    expect(getUserAvatarInitialsPresentation("Local", 48, true).text).toBe("Lo")

    for (const size of [24, 28, 32, 48, 64]) {
      const presentation = getUserAvatarInitialsPresentation("本地", size, true)
      const charCount = Array.from(presentation.text).length
      const worstCaseWidth = charCount * presentation.textStyle.fontSize
      const lineHeight = presentation.textStyle.lineHeight ?? presentation.textStyle.fontSize
      const cornerRadiusFromCenter = Math.hypot(worstCaseWidth / 2, lineHeight / 2)
      expect(presentation.textStyle.fontSize).toBeGreaterThanOrEqual(12)
      expect(cornerRadiusFromCenter).toBeLessThan(size / 2)
    }
  })
})
