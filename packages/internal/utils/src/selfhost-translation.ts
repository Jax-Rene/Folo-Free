export type BilingualEntry = { title: string; html: string; cached?: boolean }
export type TranslationProgress = {
  total: number
  translatedCount: number
  done: boolean
  nextStart: number | null
}

export type TranslationResult = BilingualEntry | (BilingualEntry & TranslationProgress)

const CHUNK_SIZE = 6

// Each response includes all cached translations. Follow the exact gap returned by the
// server, even when another reader has already filled the next sequential range.
export async function translateArticle(
  signal: AbortSignal,
  request: (start: number, count: number) => Promise<TranslationResult>,
  publish: (result: TranslationResult) => void,
) {
  let start = 0
  let previousCount = 0
  let expectedTotal: number | undefined
  while (!signal.aborted) {
    const result = await request(start, CHUNK_SIZE)
    if (signal.aborted) return

    // Older servers only return the complete title and HTML.
    if (!("total" in result)) {
      if (
        expectedTotal !== undefined ||
        "done" in result ||
        "translatedCount" in result ||
        "nextStart" in result
      ) {
        throw new Error("Missing translation progress")
      }
      publish(result)
      return
    }
    const { total, translatedCount, done, nextStart } = result
    if (
      !Number.isSafeInteger(total) ||
      (expectedTotal !== undefined && total !== expectedTotal) ||
      !Number.isSafeInteger(translatedCount) ||
      translatedCount <= previousCount ||
      translatedCount > total ||
      done !== (translatedCount === total)
    ) {
      throw new Error("Invalid translation progress")
    }
    publish(result)
    if (done) return
    if (
      nextStart === null ||
      !Number.isSafeInteger(nextStart) ||
      nextStart < 0 ||
      nextStart >= total ||
      (nextStart >= start && nextStart < start + CHUNK_SIZE)
    ) {
      throw new Error("Invalid next translation range")
    }
    expectedTotal = total
    previousCount = translatedCount
    start = nextStart
  }
}
