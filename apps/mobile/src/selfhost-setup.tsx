import "./global.css"

import { registerRootComponent, reloadAppAsync } from "expo"
import { getLocales } from "expo-localization"
import { useState } from "react"
import { Alert, Button, Text, TextInput, View } from "react-native"

import { configureQAOrigin } from "./lib/selfhost-config"

const labels = {
  en: [
    "Enter your isolated HTTPS server. Clear app data to change servers.",
    "Continue",
    "Check the HTTPS address or restart the app.",
  ],
  zh: [
    "输入隔离测试服务的 HTTPS 地址。更换服务前需清除应用数据。",
    "继续",
    "请检查 HTTPS 地址或重启应用。",
  ],
  ja: [
    "テスト用 HTTPS サーバーを入力してください。変更にはアプリデータの消去が必要です。",
    "続ける",
    "HTTPS アドレスを確認するか、アプリを再起動してください。",
  ],
} as const
const language = getLocales()[0]?.languageCode
const [hint, submit, error] = labels[language === "zh" || language === "ja" ? language : "en"]

function Setup() {
  const [input, setInput] = useState("")
  const save = async () => {
    try {
      if (configureQAOrigin(input)) {
        await reloadAppAsync("QA server configured")
        return
      }
    } catch {
      // Never fall back to the upstream API.
    }
    Alert.alert(error)
  }
  return (
    <View className="flex-1 justify-center gap-5 bg-system-background px-6">
      <Text className="text-center text-3xl font-semibold text-label">Folo Self-host QA</Text>
      <Text className="text-secondary-label">{hint}</Text>
      <TextInput
        testID="qa-origin"
        className="rounded-xl bg-secondary-system-background p-4 text-label"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        placeholder="https://"
        value={input}
        onChangeText={setInput}
        onSubmitEditing={save}
      />
      <Button title={submit} onPress={save} />
    </View>
  )
}

registerRootComponent(Setup)
