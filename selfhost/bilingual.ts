import { Parser } from "htmlparser2"

import { escapeXml, Problem } from "./feeds.ts"

const boundary =
  /^(?:address|article|aside|blockquote|br|caption|dd|details|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|td|th|tr|ul)$/

export function isTranslatable(text: string): boolean {
  return /\p{L}/u.test(text)
}

function parseTranslationJson(raw: string): Record<string, unknown> {
  const tryParse = (input: string) => {
    const parsed = JSON.parse(input) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Problem(502, "Invalid translation response")
    }
    return parsed as Record<string, unknown>
  }
  try {
    return tryParse(raw)
  } catch {
    const trimmed = raw.trim()
    if (trimmed.startsWith("```") && trimmed.endsWith("```")) {
      const inner = trimmed.replace(/^```(?:json)?[ \t]*\r?\n?/i, "").slice(0, -3).trim()
      try {
        return tryParse(inner)
      } catch {
        throw new Problem(502, "Invalid translation response")
      }
    }
    throw new Problem(502, "Invalid translation response")
  }
}

function normalizePart(value: unknown): string {
  if (typeof value === "string") return value.trim()
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  return ""
}

// Keep offsets in the sanitized feed HTML. Neither links nor markup go to the model.
export function segmentArticle(title: string, html: string) {
  const texts = [title]
  const offsets: number[] = []
  let current = ""
  let pre = 0
  const flush = (offset: number) => {
    const text = current.replace(/\s+/g, " ").trim()
    if (text) {
      texts.push(text)
      offsets.push(offset)
    }
    current = ""
  }
  const parser = new Parser({
    onopentag(name) {
      if (boundary.test(name)) flush(parser.startIndex)
      if (name === "pre") pre++
    },
    onclosetag(name) {
      if (name === "pre") pre--
      if (boundary.test(name)) flush(parser.startIndex)
    },
    ontext(value) {
      if (pre) return
      let start = 0
      for (const match of value.matchAll(/\r?\n(?:[ \t]*\r?\n)+/g)) {
        current += value.slice(start, match.index)
        flush(parser.startIndex + match.index)
        start = match.index + match[0].length
      }
      current += value.slice(start)
    },
  })
  parser.end(html)
  flush(html.length)
  return {
    texts,
    render(translations: (string | null | undefined)[], language: string) {
      let start = 0
      let body = ""
      for (const [index, offset] of offsets.entries()) {
        body += html.slice(start, offset)
        const part = translations[index + 1]
        if (typeof part === "string" && part.trim() !== "") {
          body += `<span lang="${escapeXml(language)}" dir="auto">${escapeXml(part)}</span>`
        }
        start = offset
      }
      return { title: translations[0] ?? "", html: body + html.slice(start) }
    },
  }
}

export type TranslateBlocksOptions = {
  maxBatchChars?: number
  maxBatchItems?: number
}

// Stable IDs prevent a missing or reordered paragraph from shifting the rest of the article.
export async function translateBlocks(
  texts: string[],
  complete: (input: string) => Promise<string>,
  options: TranslateBlocksOptions = {},
) {
  const maxBatchChars = options.maxBatchChars ?? 4500
  const maxBatchItems = options.maxBatchItems ?? 48
  const output = texts.map(() => "")
  let batch: Record<string, string> = {}
  let size = 0
  let serial = 0
  const send = async () => {
    const ids = Object.keys(batch)
    if (!ids.length) return
    const raw = await complete(JSON.stringify(batch))
    const parsed = parseTranslationJson(raw)
    const resolved: Record<string, string> = {}
    for (const id of ids) {
      const part = normalizePart(parsed[id])
      if (part) resolved[id] = part
    }
    const missing = ids.filter((id) => !resolved[id])
    if (missing.length === ids.length) throw new Problem(502, "Incomplete translation")
    if (missing.length > 0) {
      const missingBatch = Object.fromEntries(missing.map((id) => [id, batch[id]]))
      const retryRaw = await complete(JSON.stringify(missingBatch))
      const retryParsed = parseTranslationJson(retryRaw)
      for (const id of missing) {
        const part = normalizePart(retryParsed[id])
        if (part) resolved[id] = part
      }
    }
    for (const id of ids) {
      const part = resolved[id] || (!isTranslatable(batch[id]) ? batch[id] : "")
      if (!part) throw new Problem(502, "Missing paragraph")
      const index = Number(id.split("_")[0])
      output[index] += (output[index] ? " " : "") + part
    }
    batch = {}
    size = 0
  }
  for (const [index, text] of texts.entries()) {
    if (!isTranslatable(text)) {
      output[index] = text
      continue
    }
    let rest = text
    while (rest) {
      let end = Math.min(maxBatchChars, rest.length)
      if (end < rest.length) {
        const minSplit = Math.floor(maxBatchChars / 2)
        const split = Math.max(
          ...["。", "！", "？", ". ", " "].map((s) => rest.lastIndexOf(s, end - 1)),
        )
        if (split > minSplit) end = split + 1
        if (/[\uD800-\uDBFF]/.test(rest[end - 1])) end--
      }
      if (size > 0 && (size + end > maxBatchChars || Object.keys(batch).length >= maxBatchItems))
        await send()
      batch[`${index}_${serial++}`] = rest.slice(0, end)
      size += end
      rest = rest.slice(end).trimStart()
    }
  }
  if (size) await send()
  return output
}
