export interface GitHubReleaseAsset {
  name: string
  size: number
  url: string
}

export interface GitHubReleaseInfo {
  tag: string
  version: string
  name: string
  url: string
  publishedAt: string | null
  notes: string
  assets: {
    android?: GitHubReleaseAsset
    macos?: GitHubReleaseAsset
  }
}

const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/
const VERSION_PATTERN = /^v?(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/

export function compareSemver(a: string, b: string): number {
  const ma = VERSION_PATTERN.exec(a.trim())
  const mb = VERSION_PATTERN.exec(b.trim())
  if (!ma || !mb) return 0
  for (let i = 1; i <= 3; i++) {
    const diff = Number(ma[i]) - Number(mb[i])
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

function pickAsset(
  assets: GitHubReleaseAsset[],
  matchers: RegExp[],
): GitHubReleaseAsset | undefined {
  for (const matcher of matchers) {
    const found = assets.find((asset) => matcher.test(asset.name))
    if (found) return found
  }
  return undefined
}

export function parseGitHubRelease(raw: unknown, repo: string): GitHubReleaseInfo | null {
  if (!REPO_PATTERN.test(repo) || !raw || typeof raw !== "object") return null
  const record = raw as Record<string, unknown>
  if (record.draft === true || record.prerelease === true) return null

  const tag = typeof record.tag_name === "string" ? record.tag_name.trim() : ""
  const versionMatch = VERSION_PATTERN.exec(tag)
  if (!versionMatch) return null
  const version = `${Number(versionMatch[1])}.${Number(versionMatch[2])}.${Number(versionMatch[3])}`

  const releasePrefix = `https://github.com/${repo}/releases/`
  const url = typeof record.html_url === "string" ? record.html_url.trim() : ""
  if (!url.startsWith(releasePrefix)) return null

  const name =
    typeof record.name === "string" && record.name.trim() ? record.name.trim().slice(0, 120) : tag
  const publishedAt =
    typeof record.published_at === "string" && record.published_at.trim()
      ? record.published_at.trim()
      : null
  const notes =
    typeof record.body === "string" ? record.body.replace(/\r\n/g, "\n").trim().slice(0, 800) : ""

  const downloadPrefix = `https://github.com/${repo}/releases/download/`
  const rawAssets = Array.isArray(record.assets) ? record.assets : []
  const validAssets: GitHubReleaseAsset[] = []
  for (const item of rawAssets) {
    if (!item || typeof item !== "object") continue
    const a = item as Record<string, unknown>
    const assetName = typeof a.name === "string" ? a.name.trim() : ""
    const assetUrl = typeof a.browser_download_url === "string" ? a.browser_download_url.trim() : ""
    const assetSize = typeof a.size === "number" ? a.size : 0
    if (
      !assetName ||
      !assetUrl.startsWith(downloadPrefix) ||
      !Number.isSafeInteger(assetSize) ||
      assetSize < 1 ||
      assetSize > 512 * 1024 * 1024
    ) {
      continue
    }
    validAssets.push({ name: assetName, size: assetSize, url: assetUrl })
  }

  const android = pickAsset(validAssets, [/reader.*\.apk$/i, /android.*\.apk$/i, /\.apk$/i])
  const macos = pickAsset(validAssets, [/macos.*\.zip$/i, /mac.*\.zip$/i])

  return {
    tag,
    version,
    name,
    url,
    publishedAt,
    notes,
    assets: {
      ...(android ? { android } : {}),
      ...(macos ? { macos } : {}),
    },
  }
}

export interface GitHubReleaseCheckerOptions {
  fetchImpl?: typeof fetch
  ttlMs?: number
  errorTtlMs?: number
  minForceIntervalMs?: number
  timeoutMs?: number
  now?: () => number
}

export function createGitHubReleaseChecker(
  repo: string,
  options: GitHubReleaseCheckerOptions = {},
): (args?: { force?: boolean }) => Promise<GitHubReleaseInfo | null> {
  const normalizedRepo = repo.trim()
  if (!REPO_PATTERN.test(normalizedRepo)) {
    return async () => null
  }
  const fetchImpl = options.fetchImpl ?? fetch
  const ttlMs = options.ttlMs ?? 15 * 60_000
  const errorTtlMs = options.errorTtlMs ?? 3 * 60_000
  const minForceIntervalMs = options.minForceIntervalMs ?? 60_000
  const timeoutMs = options.timeoutMs ?? 8_000
  const now = options.now ?? Date.now

  let cachedValue: GitHubReleaseInfo | null = null
  let cachedAt = 0
  let expiresAt = 0
  let inFlight: Promise<GitHubReleaseInfo | null> | null = null

  const endpoint = `https://api.github.com/repos/${normalizedRepo}/releases/latest`

  return async ({ force = false } = {}) => {
    const current = now()
    if (!force && expiresAt > current) {
      return cachedValue
    }
    if (force && cachedAt > 0 && current - cachedAt < minForceIntervalMs) {
      return cachedValue
    }
    if (inFlight) return inFlight

    inFlight = (async () => {
      try {
        const res = await fetchImpl(endpoint, {
          headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": "Folo-Free-Server",
          },
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "follow",
        })
        if (!res.ok) {
          cachedAt = now()
          expiresAt = cachedAt + errorTtlMs
          return cachedValue
        }
        const payload = await res.json()
        const parsed = parseGitHubRelease(payload, normalizedRepo)
        cachedAt = now()
        if (parsed) {
          cachedValue = parsed
          expiresAt = cachedAt + ttlMs
          return parsed
        }
        expiresAt = cachedAt + errorTtlMs
        return cachedValue
      } catch {
        cachedAt = now()
        expiresAt = cachedAt + errorTtlMs
        return cachedValue
      } finally {
        inFlight = null
      }
    })()

    return inFlight
  }
}
