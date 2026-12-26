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

export interface ParsedGitHubRelease extends GitHubReleaseInfo {
  assets: {
    android?: GitHubReleaseAsset
    nativeAndroid?: GitHubReleaseAsset
    macos?: GitHubReleaseAsset
  }
}

const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/
const VERSION_PATTERN = /^v?(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/
const MAX_ASSET_SIZE = 512 * 1024 * 1024
const RELEASE_URL_PATTERN =
  /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/releases\/tag\/(v?\d{1,5}\.\d{1,5}\.\d{1,5})$/

// Exact APK filenames used to match native reader builds on GitHub Releases.
// Filename matching only prevents cross-app prompt confusion and is never security authentication.
export const NATIVE_READER_APK_NAMES = [
  "Folo-Free-Reader.apk",
  "dev.jaxrene.folo.selfhost.reader.apk",
] as const

const NATIVE_READER_APK_NAME_SET = new Set<string>(NATIVE_READER_APK_NAMES)
const NATIVE_READER_APK_NAME_LOWER_SET = new Set<string>(
  NATIVE_READER_APK_NAMES.map((name) => name.toLowerCase()),
)

function isNativeReaderApkName(name: unknown): boolean {
  return typeof name === "string" && NATIVE_READER_APK_NAME_LOWER_SET.has(name.trim().toLowerCase())
}

function parseSemver(value: string): string | null {
  const match = VERSION_PATTERN.exec(value)
  if (!match) return null
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`
}

function parseReleasePageRepo(url: string, expectedTag: string): string | null {
  const match = RELEASE_URL_PATTERN.exec(url)
  if (!match) return null
  const [, owner, repoName, urlTag] = match
  if (
    !owner ||
    !repoName ||
    !urlTag ||
    owner === "." ||
    owner === ".." ||
    repoName === "." ||
    repoName === ".." ||
    urlTag !== expectedTag
  ) {
    return null
  }
  return `${owner}/${repoName}`
}

function isNativeReaderAsset(
  asset: unknown,
  repo: string,
  tag: string,
): asset is GitHubReleaseAsset {
  if (!asset || typeof asset !== "object") return false
  const candidate = asset as Partial<GitHubReleaseAsset>
  if (typeof candidate.name !== "string" || !NATIVE_READER_APK_NAME_SET.has(candidate.name)) {
    return false
  }
  if (
    typeof candidate.size !== "number" ||
    !Number.isSafeInteger(candidate.size) ||
    candidate.size < 1 ||
    candidate.size > MAX_ASSET_SIZE
  ) {
    return false
  }
  return candidate.url === `https://github.com/${repo}/releases/download/${tag}/${candidate.name}`
}

function pickNativeReaderAsset(
  assets: GitHubReleaseAsset[],
  repo: string,
  tag: string,
): GitHubReleaseAsset | undefined {
  for (const name of NATIVE_READER_APK_NAMES) {
    const found = assets.find(
      (asset) => asset.name === name && isNativeReaderAsset(asset, repo, tag),
    )
    if (found) return found
  }
  return undefined
}

function resolveNativeReaderAsset(
  release: ParsedGitHubRelease | null | undefined,
): GitHubReleaseAsset | null {
  if (!release || typeof release !== "object") return null
  const tag = typeof release.tag === "string" ? release.tag : ""
  const version = typeof release.version === "string" ? release.version : ""
  const tagVersion = parseSemver(tag)
  const releaseVersion = parseSemver(version)
  if (!tagVersion || !releaseVersion || tagVersion !== releaseVersion) return null
  if (typeof release.url !== "string") return null
  const repo = parseReleasePageRepo(release.url, tag)
  if (!repo) return null
  const assets = release.assets
  if (!assets || typeof assets !== "object") return null
  // Prefer the dedicated parsed native slot; fall back to assets.android for older release providers.
  const candidate =
    "nativeAndroid" in assets && assets.nativeAndroid !== undefined
      ? assets.nativeAndroid
      : assets.android
  return isNativeReaderAsset(candidate, repo, tag) ? candidate : null
}

function buildClientRelease(
  release: GitHubReleaseInfo,
  android: GitHubReleaseAsset | undefined,
): GitHubReleaseInfo {
  const assets = release.assets && typeof release.assets === "object" ? release.assets : undefined
  const macos = assets?.macos && typeof assets.macos === "object" ? assets.macos : undefined
  return {
    tag: release.tag,
    version: release.version,
    name: release.name,
    url: release.url,
    publishedAt: release.publishedAt,
    notes: release.notes,
    assets: {
      ...(android ? { android: { ...android } } : {}),
      ...(macos ? { macos: { ...macos } } : {}),
    },
  }
}

export function isNativeReaderGitHubRelease(
  release: ParsedGitHubRelease | null | undefined,
): release is GitHubReleaseInfo {
  return resolveNativeReaderAsset(release) !== null
}

export function selectGitHubReleaseForClient(
  release: ParsedGitHubRelease | null | undefined,
  { native }: { native: boolean },
): GitHubReleaseInfo | null {
  if (!release || typeof release !== "object") return null
  if (native) {
    const nativeAndroid = resolveNativeReaderAsset(release)
    if (!nativeAndroid) return null
    return buildClientRelease(release, nativeAndroid)
  }
  const assets = release.assets && typeof release.assets === "object" ? release.assets : undefined
  const candidate =
    assets?.android && typeof assets.android === "object" ? assets.android : undefined
  const repo =
    typeof release.url === "string" ? parseReleasePageRepo(release.url, release.tag) : null
  const publicAndroid =
    candidate &&
    repo &&
    !isNativeReaderApkName(candidate.name) &&
    candidate.url ===
      `https://github.com/${repo}/releases/download/${release.tag}/${candidate.name}`
      ? candidate
      : undefined
  return buildClientRelease(release, publicAndroid)
}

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

export function parseGitHubRelease(raw: unknown, repo: string): ParsedGitHubRelease | null {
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
      assetSize > MAX_ASSET_SIZE
    ) {
      continue
    }
    validAssets.push({ name: assetName, size: assetSize, url: assetUrl })
  }

  // Keep native reader and public Android APKs distinct so mixed releases serve each client safely.
  const nativeAndroid =
    parseReleasePageRepo(url, tag) === repo
      ? pickNativeReaderAsset(validAssets, repo, tag)
      : undefined
  const publicAssets = validAssets.filter(
    (asset) =>
      !isNativeReaderApkName(asset.name) && asset.url === `${downloadPrefix}${tag}/${asset.name}`,
  )
  const android = pickAsset(publicAssets, [/^Folo-Free-Android\.apk$/i, /android.*\.apk$/i])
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
      ...(nativeAndroid ? { nativeAndroid } : {}),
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
): (args?: { force?: boolean }) => Promise<ParsedGitHubRelease | null> {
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

  let cachedValue: ParsedGitHubRelease | null = null
  let cachedAt = 0
  let expiresAt = 0
  let inFlight: Promise<ParsedGitHubRelease | null> | null = null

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
