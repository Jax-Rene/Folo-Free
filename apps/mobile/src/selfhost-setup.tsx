import "./global.css"

import { registerRootComponent, reloadAppAsync } from "expo"
import { getLocales } from "expo-localization"
import { useState } from "react"
import { Alert, Button, Text, TextInput, View } from "react-native"
import { useCurrentColorsVariants } from "react-native-uikit-colors"

import { configureQAOrigin } from "./lib/selfhost-config"
import { probeQAOrigin } from "./lib/selfhost-qa"

const labels = {
  en: [
    "Enter your isolated HTTPS server. Clear app data to change servers.",
    "Continue",
    "Check the HTTPS address, certificate and native reader setting.",
  ],
  zh: [
    "输入隔离测试服务的 HTTPS 地址。更换服务前需清除应用数据。",
    "继续",
    "连接失败，请检查 HTTPS 地址、证书和服务端原生阅读开关。",
  ],
  ja: [
    "テスト用 HTTPS サーバーを入力してください。変更にはアプリデータの消去が必要です。",
    "続ける",
    "HTTPS アドレス、証明書、サーバーのリーダー設定を確認してください。",
  ],
} as const
const language = getLocales()[0]?.languageCode
const [hint, submit, error] = labels[language === "zh" || language === "ja" ? language : "en"]

function Setup() {
  const colors = useCurrentColorsVariants()
  const [input, setInput] = useState("")
  const [checking, setChecking] = useState(false)
  const save = async () => {
    if (checking) return
    setChecking(true)
    try {
      if ((await probeQAOrigin(input)) && configureQAOrigin(input)) {
        await reloadAppAsync("QA server configured")
        return
      }
    } catch {
      // Never fall back to the upstream API.
    }
    setChecking(false)
    Alert.alert(error)
  }
  return (
    <View style={colors} className="flex-1 justify-center gap-5 bg-system-background px-6">
      <Text className="text-center text-[28px] font-semibold text-label">Folo Self-host QA</Text>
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
      <Button disabled={checking} testID="qa-continue" title={submit} onPress={save} />
    </View>
  )
}

registerRootComponent(Setup)
