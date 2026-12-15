import { useWhoami } from "@follow/store/user/hooks"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { AppState } from "react-native"

import { GroupedInsetListCard, GroupedInsetListCell } from "@/src/components/ui/grouped/GroupedList"
import { Switch } from "@/src/components/ui/switch/Switch"

import {
  checkReaderUpdate,
  clearStagedReader,
  installStagedReader,
  readerAutoUpdates,
  readerInstallAllowed,
  requestReaderPermission,
  resumeReaderUpdate,
  setReaderAutoUpdates,
} from "./reader-update"

export function ReaderUpdateListener() {
  const user = useWhoami()
  useEffect(() => {
    if (!user?.id) return
    void resumeReaderUpdate()
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void resumeReaderUpdate()
      if (state === "background") void installStagedReader()
    })
    return () => {
      subscription.remove()
      clearStagedReader()
    }
  }, [user?.id])
  return null
}

export function ReaderUpdateSettings() {
  const { t } = useTranslation()
  const [enabled, setEnabled] = useState(readerAutoUpdates)
  const [allowed, setAllowed] = useState(readerInstallAllowed)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setAllowed(readerInstallAllowed())
    })
    return () => subscription.remove()
  }, [])
  return (
    <GroupedInsetListCard>
      <GroupedInsetListCell
        label={t("update.reader.auto")}
        description={t("update.reader.description")}
      >
        <Switch
          size="sm"
          testID="reader-auto-update"
          value={enabled}
          onValueChange={(value) => {
            setEnabled(value)
            setReaderAutoUpdates(value)
            if (value) void checkReaderUpdate()
          }}
        />
      </GroupedInsetListCell>
      {enabled && !allowed && (
        <GroupedInsetListCell
          label={t("update.reader.authorize")}
          description={t("update.reader.permission_hint")}
          testID="reader-update-permission"
          onPress={() => void requestReaderPermission()}
        />
      )}
      <GroupedInsetListCell
        label={busy ? t("update.reader.checking") : t("update.reader.check")}
        testID="reader-check-update"
        onPress={() => {
          if (busy) return
          setBusy(true)
          void checkReaderUpdate("manual").finally(() => setBusy(false))
        }}
      />
    </GroupedInsetListCard>
  )
}
