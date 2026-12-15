import "./global.css"

import { registerRootComponent, reloadAppAsync } from "expo"
import { getLocales } from "expo-localization"
import { useCallback, useEffect, useState } from "react"
import { ActivityIndicator, Button, Text, TextInput, View } from "react-native"
import { useCurrentColorsVariants } from "react-native-uikit-colors"

import { configureQAOrigin } from "./lib/selfhost-config"
import { parseQAOrigin } from "./lib/selfhost-origin"
import { probeQAOrigin } from "./lib/selfhost-qa"

const labels = {
  en: [
    "Enter the HTTPS address of your reader.",
    "Continue",
    "Couldn’t connect to the reader. Check your connection and try again.",
    "Retry",
  ],
  zh: ["输入阅读器的 HTTPS 地址。", "继续", "无法连接阅读器，请检查网络后重试。", "重试"],
  ja: [
    "リーダーの HTTPS アドレスを入力してください。",
    "続ける",
    "接続できません。ネットワークを確認して再度お試しください。",
    "再試行",
  ],
} as const
const language = getLocales()[0]?.languageCode
const [hint, submit, error, retry] =
  labels[language === "zh" || language === "ja" ? language : "en"]
const preset = parseQAOrigin(process.env.EXPO_PUBLIC_READER_ORIGIN || "")

function Setup() {
  const colors = useCurrentColorsVariants()
  const [input, setInput] = useState(preset || "")
  const [checking, setChecking] = useState(!!preset)
  const [failed, setFailed] = useState(false)
  const save = useCallback(async () => {
    setChecking(true)
    setFailed(false)
    try {
      if ((await probeQAOrigin(input)) && configureQAOrigin(input)) {
        await reloadAppAsync("QA server configured")
        return
      }
    } catch {
      // Never fall back to the upstream API.
    }
    setChecking(false)
    setFailed(true)
  }, [input])

  useEffect(() => {
    if (preset) void save()
  }, [save])

  return (
    <View style={colors} className="flex-1 justify-center gap-5 bg-system-background px-6">
      <Text className="text-center text-[28px] font-semibold text-label">Folo Free</Text>
      {!preset && (
        <>
          <Text className="text-secondary-label">{hint}</Text>
          <TextInput
            testID="qa-origin"
            className="rounded-xl bg-secondary-system-background p-4 text-label"
            editable={!checking}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder="https://"
            value={input}
            onChangeText={setInput}
            onSubmitEditing={save}
          />
        </>
      )}
      {failed && <Text className="text-center text-red">{error}</Text>}
      {checking ? (
        <ActivityIndicator />
      ) : (
        <Button testID="qa-continue" title={failed ? retry : submit} onPress={save} />
      )}
    </View>
  )
}

registerRootComponent(Setup)
