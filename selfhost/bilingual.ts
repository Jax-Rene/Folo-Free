import { Parser } from "htmlparser2"

import { escapeXml, Problem } from "./feeds.ts"

const boundary =
  /^(?:address|article|aside|blockquote|br|caption|dd|details|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|td|th|tr|ul)$/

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
    render(translations: string[], language: string) {
      let start = 0
      let body = ""
      for (const [index, offset] of offsets.entries()) {
        body += html.slice(start, offset)
        body += `<span lang="${escapeXml(language)}" dir="auto">${escapeXml(translations[index + 1])}</span>`
        start = offset
      }
      return { title: translations[0], html: body + html.slice(start) }
    },
  }
}

// Stable IDs prevent a missing or reordered paragraph from shifting the rest of the article.
export async function translateBlocks(
  texts: string[],
  complete: (input: string) => Promise<string>,
) {
  const output = texts.map(() => "")
  let batch: Record<string, string> = {}
  let size = 0
  let serial = 0
  const send = async () => {
    const raw = await complete(JSON.stringify(batch))
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Problem(502, "Invalid translation response")
    }
    const ids = Object.keys(batch)
    if (!parsed || Array.isArray(parsed) || Object.keys(parsed).length !== ids.length)
      throw new Problem(502, "Incomplete translation")
    for (const id of ids) {
      const part = parsed[id]
      if (typeof part !== "string" || !part.trim()) throw new Problem(502, "Missing paragraph")
      const index = Number(id.split("_")[0])
      output[index] += (output[index] ? " " : "") + part.trim()
    }
    batch = {}
    size = 0
  }
  for (const [index, text] of texts.entries()) {
    let rest = text
    while (rest) {
      let end = Math.min(4500, rest.length)
      if (end < rest.length) {
        const split = Math.max(
          ...["。", "！", "？", ". ", " "].map((s) => rest.lastIndexOf(s, end - 1)),
        )
        if (split > 2250) end = split + 1
        if (/[\uD800-\uDBFF]/.test(rest[end - 1])) end--
      }
      if (size + end > 4500 || Object.keys(batch).length >= 48) await send()
      batch[`${index}_${serial++}`] = rest.slice(0, end)
      size += end
      rest = rest.slice(end).trimStart()
    }
  }
  if (size) await send()
  return output
}
