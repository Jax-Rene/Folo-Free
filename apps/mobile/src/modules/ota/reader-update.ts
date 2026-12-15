import { requireOptionalNativeModule } from "expo"
import { nativeApplicationVersion } from "expo-application"
import { t } from "i18next"
import { Alert, AppState } from "react-native"

import { getCookie } from "@/src/lib/auth"
import { kv } from "@/src/lib/kv"
import { selfhostQAOrigin } from "@/src/lib/selfhost-config"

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

const updates = selfhostQAOrigin
  ? requireOptionalNativeModule<ReaderUpdates>("ReaderUpdates")
  : null
const enabledKey = "reader.update.enabled"
const promptKey = "reader.update.prompt"
let stagedCode: number | undefined
let requestedCode: number | undefined
let session = 0

export const readerAutoUpdates = () => kv.getSync(enabledKey) !== "off"
export const setReaderAutoUpdates = (enabled: boolean) => {
  kv.setSync(enabledKey, enabled ? "on" : "off")
  if (!enabled) stagedCode = undefined
}
export const readerInstallAllowed = () => updates?.canInstall() ?? false

const notice = (message: string) => Alert.alert("Folo Free", message)
const failed = () => notice(t("update.reader.failed"))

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

// Only replace the app automatically once it has left the foreground.
export async function installStagedReader() {
  if (stagedCode && readerAutoUpdates() && AppState.currentState === "background") {
    await install(stagedCode, true)
  }
}

export async function checkReaderUpdate(mode: Check = "auto") {
  const manual = mode !== "auto"
  if (!selfhostQAOrigin || !updates || (!manual && !readerAutoUpdates())) return
  const startedIn = session
  try {
    const cookie = (await getCookie())?.match(
      /(?:^|;\s*)(folo-selfhost\.session_token=[a-f0-9]{64})(?:;|$)/,
    )?.[1]
    if (!cookie) {
      if (manual) failed()
      return
    }
    const release = await updates.check(selfhostQAOrigin, cookie, mode)
    if (session !== startedIn || (!manual && !readerAutoUpdates())) return
    stagedCode = undefined
    if (release.status === "current" || release.status === "installing") {
      if (manual)
        notice(
          release.status === "current"
            ? t("update.reader.current", { version: nativeApplicationVersion })
            : t("update.reader.installing"),
        )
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
            { text: t("update.reader.download"), onPress: () => void checkReaderUpdate("metered") },
          ],
        )
      return
    }
    const prompt = `${release.code}:${release.status}`
    if (!manual && kv.getSync(promptKey) === prompt) return
    if (!manual) kv.setSync(promptKey, prompt)
    const permission = release.status === "permission"
    Alert.alert(title, permission ? t("update.reader.permission_hint") : t("update.reader.ready"), [
      later,
      permission
        ? {
            text: t("update.reader.authorize"),
            onPress: () => void requestReaderPermission(manual ? release.code : undefined),
          }
        : { text: t("update.store.update"), onPress: () => void install(release.code, false) },
    ])
  } catch {
    // A reader on an older server or an offline device must still open normally.
    if (manual) failed()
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
}
