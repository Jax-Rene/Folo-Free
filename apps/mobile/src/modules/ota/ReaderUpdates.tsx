import { useWhoami } from "@follow/store/user/hooks"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { AppState, View } from "react-native"

import { GroupedInsetListCard, GroupedInsetListCell } from "@/src/components/ui/grouped/GroupedList"
import { Switch } from "@/src/components/ui/switch/Switch"
import { Text } from "@/src/components/ui/typography/Text"

import {
  checkReaderUpdate,
  clearStagedReader,
  installReaderUpdate,
  installStagedReader,
  openReaderUpdateUrl,
  readerAutoUpdates,
  readerInstallAllowed,
  requestReaderPermission,
  resumeReaderUpdate,
  setReaderAutoUpdates,
  useReaderUpdateState,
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
  const updateState = useReaderUpdateState()
  const isChecking = busy || updateState.checking
  const available = updateState.available

  const availableDescription = (() => {
    if (!available) return undefined
    if (available.source === "github") {
      return t("update.reader.github_message", { version: available.tag })
    }
    switch (available.status) {
      case "ready":
      case "confirm": {
        return t("update.reader.install_now")
      }
      case "wifi": {
        return t("update.reader.metered", { size: Math.ceil(available.size / 1_000_000) })
      }
      case "permission": {
        return t("update.reader.permission_hint")
      }
      case "installing": {
        return t("update.reader.installing")
      }
    }
  })()

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setAllowed(readerInstallAllowed())
    })
    return () => subscription.remove()
  }, [])

  const handleAvailablePress = () => {
    if (!available || isChecking) return
    if (available.source === "github") {
      void openReaderUpdateUrl(available)
      return
    }
    switch (available.status) {
      case "ready":
      case "confirm": {
        void installReaderUpdate(available.code)
        return
      }
      case "wifi": {
        setBusy(true)
        void checkReaderUpdate("metered").finally(() => setBusy(false))
        return
      }
      case "permission": {
        void requestReaderPermission(available.code)
        return
      }
      case "installing": {
        return
      }
    }
  }

  return (
    <GroupedInsetListCard>
      {available && (
        <GroupedInsetListCell
          label={t("update.reader.available_title", {
            version: available.source === "github" ? available.tag : available.version,
          })}
          description={availableDescription}
          testID="reader-update-available"
          onPress={handleAvailablePress}
        >
          <View className="rounded-full bg-accent px-2.5 py-1">
            <Text className="text-xs font-medium text-black">
              {available.source === "github"
                ? t("update.reader.github_open")
                : available.status === "wifi"
                  ? t("update.reader.download")
                  : available.status === "permission"
                    ? t("update.reader.authorize")
                    : t("update.store.update")}
            </Text>
          </View>
        </GroupedInsetListCell>
      )}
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
        label={isChecking ? t("update.reader.checking") : t("update.reader.check")}
        testID="reader-check-update"
        onPress={() => {
          if (isChecking) return
          setBusy(true)
          void checkReaderUpdate("manual").finally(() => setBusy(false))
        }}
      />
    </GroupedInsetListCard>
  )
}
