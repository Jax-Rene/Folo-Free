import { requireOptionalNativeModule } from "expo"
import { nativeApplicationVersion } from "expo-application"
import { t } from "i18next"
import { useSyncExternalStore } from "react"
import { Alert, AppState, Linking } from "react-native"

import { getCookie } from "@/src/lib/auth"
import { kv } from "@/src/lib/kv"
import { selfhostQAOrigin } from "@/src/lib/selfhost-config"
import { selfhostQAFetch } from "@/src/lib/selfhost-qa"

type Check = "auto" | "manual" | "metered"
type Release = {
  status: "ready" | "permission" | "confirm" | "installing" | "wifi"
  code: number
  name: string
  size: number
}
interface ReaderUpdates {
  canInstall(): boolean
  openSettings(): Promise<void>
  check(origin: string, cookie: string, mode: Check): Promise<Release | { status: "current" }>
  install(versionCode: number, automatic: boolean): Promise<void>
}

interface GitHubUpdatePayload {
  github?: {
    tag?: string
    version?: string
    name?: string
    url?: string
    notes?: string
    assets?: {
      android?: {
        name?: string
        size?: number
        url?: string
      }
    }
  } | null
}

export type ReaderUpdateAvailable =
  | {
      source: "selfhost"
      version: string
      code: number
      size: number
      status: Release["status"]
    }
  | {
      source: "github"
      version: string
      tag: string
      name: string
      url: string
      downloadUrl?: string
      downloadSize?: number
      notes?: string
    }

export interface ReaderUpdateState {
  checking: boolean
  available: ReaderUpdateAvailable | null
  lastCheckedAt: number | null
}

const updates = selfhostQAOrigin
  ? requireOptionalNativeModule<ReaderUpdates>("ReaderUpdates")
  : null
const enabledKey = "reader.update.enabled"
const promptKey = "reader.update.prompt"
const githubCooldownMs = 30 * 60_000
const semverPattern = /^v?(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/
// Exact APK filenames used to match native reader builds on GitHub Releases.
// Filename matching only prevents cross-app prompt confusion and is never security authentication.
const nativeReaderApkNames = new Set([
  "Folo-Free-Reader.apk",
  "dev.jaxrene.folo.selfhost.reader.apk",
])
const githubReleaseUrlPattern =
  /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/releases\/tag\/(v?\d{1,5}\.\d{1,5}\.\d{1,5})$/

let stagedCode: number | undefined
let requestedCode: number | undefined
let session = 0
let lastGitHubCheckedAt = 0
let state: ReaderUpdateState = {
  checking: false,
  available: null,
  lastCheckedAt: null,
}
const listeners = new Set<() => void>()

const setState = (patch: Partial<ReaderUpdateState>) => {
  state = { ...state, ...patch }
  listeners.forEach((listener) => listener())
}

export const getReaderUpdateState = () => state

export const subscribeReaderUpdateState = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useReaderUpdateState = () =>
  useSyncExternalStore(subscribeReaderUpdateState, getReaderUpdateState, getReaderUpdateState)

export const compareReaderVersions = (a: string, b: string): number => {
  const ma = semverPattern.exec(a.trim())
  const mb = semverPattern.exec(b.trim())
  if (!ma || !mb) return 0
  for (let i = 1; i <= 3; i++) {
    const diff = Number(ma[i]) - Number(mb[i])
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

export const readerAutoUpdates = () => kv.getSync(enabledKey) !== "off"
export const setReaderAutoUpdates = (enabled: boolean) => {
  kv.setSync(enabledKey, enabled ? "on" : "off")
  if (!enabled) stagedCode = undefined
}
export const readerInstallAllowed = () => updates?.canInstall() ?? false

const notice = (message: string) => Alert.alert("Folo Free", message)
const failed = () => notice(t("update.reader.failed"))

const parseSemver = (value: string): string | null => {
  const match = semverPattern.exec(value)
  if (!match) return null
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`
}

const parseGitHubReleasePage = (
  value: unknown,
  expectedTag: string,
): { repo: string; url: string } | null => {
  if (typeof value !== "string" || !expectedTag) return null
  const match = githubReleaseUrlPattern.exec(value)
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
  return { repo: `${owner}/${repoName}`, url: value }
}

export const openReaderUpdateUrl = async (
  update: Extract<ReaderUpdateAvailable, { source: "github" }>,
) => {
  // Always open the GitHub release page so the user decides manually; never auto-install GitHub files.
  const page = parseGitHubReleasePage(update.url, update.tag)
  if (!page) return
  try {
    await Linking.openURL(page.url)
  } catch {
    failed()
  }
}

export const requestReaderPermission = async (code?: number) => {
  requestedCode = code
  try {
    if (!updates) throw new Error("No reader installer")
    await updates.openSettings()
  } catch {
    requestedCode = undefined
    failed()
  }
}

async function install(code: number, automatic: boolean) {
  stagedCode = undefined
  try {
    await updates?.install(code, automatic)
  } catch {
    if (!automatic) failed()
  }
}

export const installReaderUpdate = (code: number) => install(code, false)

// Only replace the app automatically once it has left the foreground.
export async function installStagedReader() {
  if (stagedCode && readerAutoUpdates() && AppState.currentState === "background") {
    await install(stagedCode, true)
  }
}

async function checkGitHubRelease(
  cookie: string,
  manual: boolean,
): Promise<Extract<ReaderUpdateAvailable, { source: "github" }> | null> {
  if (!selfhostQAOrigin) return null
  const now = Date.now()
  if (!manual && lastGitHubCheckedAt > 0 && now - lastGitHubCheckedAt < githubCooldownMs) {
    return state.available?.source === "github" ? state.available : null
  }
  try {
    const response = await selfhostQAFetch(
      `${selfhostQAOrigin}/local/update-info${manual ? "?force=1" : ""}`,
      { headers: { cookie } },
    )
    if (!response.ok) return null
    const payload = (await response.json()) as GitHubUpdatePayload
    lastGitHubCheckedAt = Date.now()
    const gh = payload.github
    if (!gh || typeof gh.version !== "string" || typeof gh.tag !== "string") return null
    const tagVersion = parseSemver(gh.tag)
    const releaseVersion = parseSemver(gh.version)
    if (!tagVersion || !releaseVersion || tagVersion !== releaseVersion) return null
    const page = parseGitHubReleasePage(gh.url, gh.tag)
    if (!page) return null
    const installedVersion = nativeApplicationVersion || "0.0.0"
    if (compareReaderVersions(releaseVersion, installedVersion) <= 0) return null
    const androidAsset = gh.assets?.android
    if (!androidAsset || typeof androidAsset.name !== "string") return null
    if (!nativeReaderApkNames.has(androidAsset.name)) return null
    const expectedDownloadUrl = `https://github.com/${page.repo}/releases/download/${gh.tag}/${androidAsset.name}`
    if (androidAsset.url !== expectedDownloadUrl) return null
    if (
      androidAsset.size !== undefined &&
      (!Number.isSafeInteger(androidAsset.size) || androidAsset.size < 1)
    ) {
      return null
    }
    const downloadSize = typeof androidAsset.size === "number" ? androidAsset.size : undefined
    return {
      source: "github",
      version: releaseVersion,
      tag: gh.tag,
      name: typeof gh.name === "string" && gh.name.trim() ? gh.name.trim() : gh.tag,
      url: page.url,
      downloadUrl: expectedDownloadUrl,
      downloadSize,
      notes: typeof gh.notes === "string" ? gh.notes.trim() : undefined,
    }
  } catch {
    return null
  }
}

export async function checkReaderUpdate(mode: Check = "auto") {
  const manual = mode !== "auto"
  if (!selfhostQAOrigin || (!manual && !readerAutoUpdates())) return
  const startedIn = session
  setState({ checking: true })
  try {
    const cookie = (await getCookie())?.match(
      /(?:^|;\s*)(folo-selfhost\.session_token=[a-f0-9]{64})(?:;|$)/,
    )?.[1]
    if (!cookie) {
      if (manual) failed()
      return
    }

    let release: Release | { status: "current" } = { status: "current" }
    let selfhostFailed = false
    if (updates) {
      try {
        release = await updates.check(selfhostQAOrigin, cookie, mode)
      } catch {
        selfhostFailed = true
      }
    }
    if (session !== startedIn || (!manual && !readerAutoUpdates())) return
    stagedCode = undefined

    if (release.status !== "current") {
      setState({
        available: {
          source: "selfhost",
          version: release.name,
          code: release.code,
          size: release.size,
          status: release.status,
        },
        lastCheckedAt: Date.now(),
      })
      if (release.status === "installing") {
        if (manual) notice(t("update.reader.installing"))
        return
      }
      if (!manual && release.status === "ready") {
        stagedCode = release.code
        await installStagedReader()
        return
      }
      if (AppState.currentState !== "active") return
      const title = `Folo Free ${release.name}`
      const later = { text: t("update.store.later"), style: "cancel" as const }
      if (release.status === "wifi") {
        if (manual)
          Alert.alert(
            title,
            t("update.reader.metered", { size: Math.ceil(release.size / 1_000_000) }),
            [
              later,
              {
                text: t("update.reader.download"),
                onPress: () => void checkReaderUpdate("metered"),
              },
            ],
          )
        return
      }
      const prompt = `${release.code}:${release.status}`
      if (!manual && kv.getSync(promptKey) === prompt) return
      if (!manual) kv.setSync(promptKey, prompt)
      const permission = release.status === "permission"
      Alert.alert(
        title,
        permission ? t("update.reader.permission_hint") : t("update.reader.ready"),
        [
          later,
          permission
            ? {
                text: t("update.reader.authorize"),
                onPress: () => void requestReaderPermission(manual ? release.code : undefined),
              }
            : { text: t("update.store.update"), onPress: () => void install(release.code, false) },
        ],
      )
      return
    }

    // Fall back to GitHub Releases when no newer signed self-hosted APK is published.
    const githubRelease = await checkGitHubRelease(cookie, manual)
    if (session !== startedIn || (!manual && !readerAutoUpdates())) return

    if (githubRelease) {
      setState({ available: githubRelease, lastCheckedAt: Date.now() })
      if (AppState.currentState !== "active") return
      const prompt = `github:${githubRelease.tag}`
      if (!manual && kv.getSync(promptKey) === prompt) return
      if (!manual) kv.setSync(promptKey, prompt)
      Alert.alert(
        `Folo Free ${githubRelease.tag}`,
        t("update.reader.github_message", { version: githubRelease.tag }),
        [
          { text: t("update.store.later"), style: "cancel" as const },
          {
            text: t("update.reader.github_open"),
            onPress: () => void openReaderUpdateUrl(githubRelease),
          },
        ],
      )
      return
    }

    setState({ available: null, lastCheckedAt: Date.now() })
    if (selfhostFailed) {
      if (manual) failed()
      return
    }
    if (manual) {
      notice(t("update.reader.current", { version: nativeApplicationVersion }))
    }
  } catch {
    // A reader on an older server or an offline device must still open normally.
    if (manual) failed()
  } finally {
    if (session === startedIn) {
      setState({ checking: false })
    }
  }
}

export async function resumeReaderUpdate() {
  const code = requestedCode
  requestedCode = undefined
  if (code && readerInstallAllowed()) return install(code, false)
  await checkReaderUpdate()
}

export function clearStagedReader() {
  session++
  stagedCode = undefined
  requestedCode = undefined
  lastGitHubCheckedAt = 0
  setState({ checking: false, available: null, lastCheckedAt: null })
}
