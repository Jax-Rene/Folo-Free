import { describe, expect, it } from "vitest"

import {
  resolveActiveViewIndex,
  resolvePagerActiveViews,
  resolveSelectTimelinePage,
} from "./pager-list-utils"

const ARTICLES = 0
const SOCIAL_MEDIA = 1
const PICTURES = 2
const VIDEOS = 3

const SELFHOST_VIEWS = [ARTICLES] as const
const SUBSCRIPTION_VIEWS = [ARTICLES, SOCIAL_MEDIA, PICTURES] as const

describe("pager-list-utils", () => {
  it("uses only Articles in selfhost QA mode and subscription views otherwise", () => {
    expect(resolvePagerActiveViews(SUBSCRIPTION_VIEWS, SELFHOST_VIEWS, true)).toBe(SELFHOST_VIEWS)
    expect(resolvePagerActiveViews(SUBSCRIPTION_VIEWS, SELFHOST_VIEWS, false)).toBe(
      SUBSCRIPTION_VIEWS,
    )
  })

  it("maps any resumed or missing selection to page 0 in selfhost QA mode", () => {
    expect(resolveActiveViewIndex(SELFHOST_VIEWS, ARTICLES, true)).toBe(0)
    expect(resolveActiveViewIndex(SELFHOST_VIEWS, SOCIAL_MEDIA, true)).toBe(0)
    expect(resolveActiveViewIndex(SELFHOST_VIEWS, PICTURES, true)).toBe(0)
    expect(resolveActiveViewIndex(SELFHOST_VIEWS, undefined, true)).toBe(0)
  })

  it("maps SELECT_TIMELINE to page 0 in selfhost QA mode and never returns -1", () => {
    expect(resolveSelectTimelinePage(SELFHOST_VIEWS, ARTICLES, true)).toBe(0)
    expect(resolveSelectTimelinePage(SELFHOST_VIEWS, SOCIAL_MEDIA, true)).toBe(0)
    expect(resolveSelectTimelinePage(SELFHOST_VIEWS, VIDEOS, true)).toBe(0)
    expect(resolveSelectTimelinePage(SELFHOST_VIEWS, undefined, true)).toBe(0)
    expect(resolveSelectTimelinePage([], ARTICLES, true)).toBeNull()
  })

  it("preserves non-selfhost active index lookup and avoids setPage(-1) on missing views", () => {
    expect(resolveActiveViewIndex(SUBSCRIPTION_VIEWS, ARTICLES, false)).toBe(0)
    expect(resolveActiveViewIndex(SUBSCRIPTION_VIEWS, PICTURES, false)).toBe(2)
    expect(resolveActiveViewIndex(SUBSCRIPTION_VIEWS, VIDEOS, false)).toBe(-1)
    expect(resolveActiveViewIndex(SUBSCRIPTION_VIEWS, undefined, false)).toBe(-1)

    expect(resolveSelectTimelinePage(SUBSCRIPTION_VIEWS, SOCIAL_MEDIA, false)).toBe(1)
    expect(resolveSelectTimelinePage(SUBSCRIPTION_VIEWS, VIDEOS, false)).toBeNull()
    expect(resolveSelectTimelinePage(SUBSCRIPTION_VIEWS, undefined, false)).toBeNull()
  })
})
