export const resolvePagerActiveViews = <TView>(
  subscriptionViews: readonly TView[],
  selfhostViews: readonly TView[],
  isSelfhost: boolean,
): readonly TView[] => (isSelfhost ? selfhostViews : subscriptionViews)

/**
 * Resolves the active pager index. In self-hosted QA mode only Articles exists, so any resumed or
 * stale selection maps to page 0 so the sole page cannot become inactive.
 */
export const resolveActiveViewIndex = <TView>(
  activeViews: readonly TView[],
  viewId: TView | undefined,
  isSelfhost: boolean,
): number => {
  if (isSelfhost) {
    return activeViews.length > 0 ? 0 : -1
  }
  if (viewId === undefined) return -1
  return activeViews.indexOf(viewId)
}

/**
 * Resolves the target page for a `SELECT_TIMELINE` event. Returns `null` when no valid page exists
 * so callers never invoke `setPage(-1)`.
 */
export const resolveSelectTimelinePage = <TView>(
  activeViews: readonly TView[],
  viewId: TView | undefined,
  isSelfhost: boolean,
): number | null => {
  if (isSelfhost) {
    return activeViews.length > 0 ? 0 : null
  }
  if (viewId === undefined) return null
  const index = activeViews.indexOf(viewId)
  return index >= 0 ? index : null
}
