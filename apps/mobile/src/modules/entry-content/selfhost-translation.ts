export const SELFHOST_TRANSLATION_CHUNK_SIZE = 6

export function getChunkStartForRatio(
  ratio: number,
  total: number,
  chunkSize = SELFHOST_TRANSLATION_CHUNK_SIZE,
): number {
  if (total <= 0) return 0
  const clamped = Math.max(0, Math.min(1, ratio))
  const index = Math.min(total - 1, Math.floor(clamped * total))
  return Math.floor(index / chunkSize) * chunkSize
}

export function getPrefetchChunkStart(
  currentStart: number,
  total: number,
  nextStart: number | null,
  chunkSize = SELFHOST_TRANSLATION_CHUNK_SIZE,
): number | null {
  if (total <= 0) return null
  const sequential = currentStart + chunkSize
  if (sequential < total) return sequential
  if (nextStart !== null && nextStart >= 0 && nextStart < total) {
    return Math.floor(nextStart / chunkSize) * chunkSize
  }
  return null
}

export function getPendingChunksForScroll(
  ratio: number,
  total: number,
  completed: ReadonlySet<number>,
  inFlight: ReadonlySet<number>,
  chunkSize = SELFHOST_TRANSLATION_CHUNK_SIZE,
): { visible: number | null; prefetch: number | null } {
  if (total <= 0) return { visible: null, prefetch: null }
  const visibleStart = getChunkStartForRatio(ratio, total, chunkSize)
  const visible = !completed.has(visibleStart) && !inFlight.has(visibleStart) ? visibleStart : null
  const prefetchStart = visibleStart + chunkSize
  const prefetch =
    prefetchStart < total && !completed.has(prefetchStart) && !inFlight.has(prefetchStart)
      ? prefetchStart
      : null
  return { visible, prefetch }
}
