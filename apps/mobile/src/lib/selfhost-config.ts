import { applicationId } from "expo-application"
import * as SecureStore from "expo-secure-store"

import { parseQAOrigin } from "./selfhost-origin"

export const isSelfhostQA = applicationId === "dev.jaxrene.folo.selfhost.reader"
const key = "folo_selfhost_qa_origin"
export const selfhostQAOrigin = isSelfhostQA ? parseQAOrigin(SecureStore.getItem(key) || "") : null

// One server per installation. Changing it requires clearing all app data, including sessions.
export const configureQAOrigin = (input: string) => {
  const origin = parseQAOrigin(input)
  if (!isSelfhostQA || !origin) return false
  const current = SecureStore.getItem(key)
  if (current) return current === origin
  SecureStore.setItem(key, origin)
  return true
}
