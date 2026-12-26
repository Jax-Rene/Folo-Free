export const ANCHOR_SELECTOR =
  "article p, article h1, article h2, article h3, article h4, article h5, article h6, article li, article blockquote, article pre, article tr, article figure"

export interface ScrollAnchor {
  index: number
  top: number
}

export function captureScrollAnchor(
  viewportTop: number,
  doc: Document = document,
): ScrollAnchor | null {
  if (!Number.isFinite(viewportTop) || viewportTop <= 0) {
    return null
  }
  const elements = doc.querySelectorAll(ANCHOR_SELECTOR)
  for (let index = 0; index < elements.length; index++) {
    const el = elements[index]
    if (!el) continue
    const rect = el.getBoundingClientRect()
    if (rect.height > 0 && rect.bottom > viewportTop) {
      return { index, top: rect.top }
    }
  }
  return null
}

export function computeScrollDelta(anchor: ScrollAnchor | null, doc: Document = document): number {
  if (!anchor) return 0
  const elements = doc.querySelectorAll(ANCHOR_SELECTOR)
  const el = elements[anchor.index]
  if (!el) return 0
  const delta = Math.round(el.getBoundingClientRect().top - anchor.top)
  return Math.abs(delta) >= 2 ? delta : 0
}
