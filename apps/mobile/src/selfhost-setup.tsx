import "./global.css"

import { registerRootComponent, reloadAppAsync } from "expo"
import { getLocales } from "expo-localization"
import { vars } from "nativewind"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { ViewStyle } from "react-native"
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native"
import { useColor, useColorsVariants, useCurrentColorsVariants } from "react-native-uikit-colors"

import { Logo } from "./components/ui/logo"
import { configureQAOrigin } from "./lib/selfhost-config"
import { parseQAOrigin } from "./lib/selfhost-origin"
import type { QAOriginProbeError } from "./lib/selfhost-qa"
import { checkQAOrigin } from "./lib/selfhost-qa"
import { getUIKitAlphaVariables } from "./lib/uikit-colors"

type SetupCopy = {
  subtitle: string
  inputLabel: string
  example: string
  submit: string
  retry: string
  checking: string
  errors: Record<QAOriginProbeError, string>
}

const labels: Record<"en" | "zh" | "ja", SetupCopy> = {
  en: {
    subtitle: "Enter your reader’s HTTPS URL.",
    inputLabel: "Reader HTTPS URL",
    example: "Example: https://reader.example.com",
    submit: "Continue",
    retry: "Retry",
    checking: "Checking reader address",
    errors: {
      invalid: "Use https:// and the server name only. Remove paths, queries and credentials.",
      incompatible: "No compatible Folo reader service was found at this address.",
      unavailable: "The reader server is temporarily unavailable. Please try again later.",
      network: "Couldn’t connect to the reader. Check your network and try again.",
    },
  },
  zh: {
    subtitle: "输入阅读器的 HTTPS 地址。",
    inputLabel: "阅读器 HTTPS 地址",
    example: "示例：https://reader.example.com",
    submit: "继续",
    retry: "重试",
    checking: "正在检查阅读器地址",
    errors: {
      invalid: "请使用 https:// 开头的站点地址，去掉路径、参数和账号密码。",
      incompatible: "该地址未提供兼容的 Folo 原生阅读器服务，请确认服务端已启用并更新。",
      unavailable: "阅读器服务暂时不可用，请稍后重试。",
      network: "无法连接阅读器，请检查网络后重试。",
    },
  },
  ja: {
    subtitle: "リーダーの HTTPS アドレスを入力してください。",
    inputLabel: "リーダーの HTTPS アドレス",
    example: "例: https://reader.example.com",
    submit: "続ける",
    retry: "再試行",
    checking: "リーダーのアドレスを確認中",
    errors: {
      invalid: "https:// で始まるサーバー名のみを入力してください。",
      incompatible:
        "このアドレスでは互換性のある Folo ネイティブリーダーサービスが見つかりませんでした。",
      unavailable: "リーダーサーバーが一時的に利用できません。しばらくしてから再度お試しください。",
      network: "リーダーに接続できませんでした。ネットワークを確認して再度お試しください。",
    },
  },
}

const language = getLocales()[0]?.languageCode
const copy = labels[language === "zh" || language === "ja" ? language : "en"]
const preset = parseQAOrigin(process.env.EXPO_PUBLIC_READER_ORIGIN || "")
const presetHost = preset ? new URL(preset).host : null
const scrollContentStyle: ViewStyle = { flexGrow: 1, justifyContent: "center" }

function Setup() {
  const { width, fontScale } = useWindowDimensions()
  // Allow for the outer margins, field padding and Android font scaling.
  const hintWidth = (Math.min(width, 480) - 82) / Math.max(fontScale, 1)
  const exampleURL =
    hintWidth >= 244
      ? "https://reader.example.com"
      : hintWidth >= 176
        ? "https://example.org"
        : "https://…"
  const colors = useCurrentColorsVariants()
  const palette = useColorsVariants()
  const alphaColors = useMemo(() => vars(getUIKitAlphaVariables(palette)), [palette])
  const placeholderColor = useColor("secondaryLabel")
  const [input, setInput] = useState(preset || "")
  const [checking, setChecking] = useState(!!preset)
  const [errorReason, setErrorReason] = useState<QAOriginProbeError | null>(null)
  const inFlightRef = useRef(false)
  const presetStartedRef = useRef(false)

  const save = useCallback(async () => {
    const target = preset || input
    if (inFlightRef.current) return
    if (!preset && !target.trim()) return

    inFlightRef.current = true
    setChecking(true)
    setErrorReason(null)
    Keyboard.dismiss()

    let reloading = false
    try {
      const result = await checkQAOrigin(target)
      if (result.ok && configureQAOrigin(result.origin)) {
        reloading = true
        await reloadAppAsync("QA server configured")
        return
      }
      setErrorReason(result.ok ? "incompatible" : result.error)
    } catch {
      // Never fall back to the upstream API.
      reloading = false
      setErrorReason("network")
    } finally {
      if (!reloading) {
        inFlightRef.current = false
        setChecking(false)
      }
    }
  }, [input])

  const handleChangeText = useCallback((value: string) => {
    setInput(value)
    setErrorReason(null)
  }, [])

  useEffect(() => {
    if (preset && !presetStartedRef.current) {
      presetStartedRef.current = true
      void save()
    }
  }, [save])

  const isEmptyManual = !preset && !input.trim()
  const buttonDisabled = checking || isEmptyManual
  const useDisabledSurface = !checking && isEmptyManual
  const buttonTitle = errorReason && errorReason !== "invalid" ? copy.retry : copy.submit

  // The setup screen precedes the reader’s font settings and database providers.
  return (
    <View style={[colors, alphaColors]} className="flex-1 bg-system-background">
      <KeyboardAvoidingView behavior="padding" className="flex-1">
        <ScrollView
          className="flex-1"
          contentContainerStyle={scrollContentStyle}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
        >
          <View className="w-full max-w-[480px] gap-6 self-center px-6 py-12">
            {/* Measure text at its final width so Android reserves space for each line. */}
            <View className="w-full gap-2">
              <View className="items-center">
                <Logo width={64} height={64} />
              </View>
              <Text
                accessibilityRole="header"
                className="mt-2 w-full text-center text-[30px] font-semibold leading-[36px] text-label"
              >
                Folo Free
              </Text>
              <Text className="w-full text-center text-[16px] leading-[23px] text-secondary-label">
                {presetHost || copy.subtitle}
              </Text>
            </View>
            <View className="w-full gap-4">
              {!preset && (
                <View className="w-full gap-2">
                  <View
                    className={`min-h-[52px] w-full flex-row items-center rounded-2xl border bg-secondary-system-background px-4 ${errorReason ? "border-red" : "border-transparent"}`}
                  >
                    <TextInput
                      testID="qa-origin"
                      className="flex-1 py-3 text-[16px] text-label"
                      placeholderTextColor={placeholderColor}
                      accessibilityLabel={copy.inputLabel}
                      accessibilityHint={copy.example}
                      editable={!checking}
                      autoCapitalize="none"
                      autoCorrect={false}
                      spellCheck={false}
                      autoComplete="off"
                      textContentType="none"
                      importantForAutofill="no"
                      keyboardType="url"
                      returnKeyType="go"
                      placeholder={exampleURL}
                      value={input}
                      onChangeText={handleChangeText}
                      onSubmitEditing={save}
                    />
                  </View>
                </View>
              )}
              {errorReason && (
                <Text
                  accessibilityLiveRegion="polite"
                  className="w-full px-1 text-[14px] leading-[20px] text-red"
                >
                  {copy.errors[errorReason]}
                </Text>
              )}
              <Pressable
                testID="qa-continue"
                accessibilityRole="button"
                accessibilityLabel={checking ? copy.checking : buttonTitle}
                accessibilityState={{ disabled: buttonDisabled, busy: checking }}
                disabled={buttonDisabled}
                onPress={save}
                className={`min-h-[50px] w-full flex-row items-center justify-center rounded-2xl px-4 py-3 active:opacity-80 ${useDisabledSurface ? "bg-secondary-system-background" : "bg-accent"}`}
              >
                {checking ? (
                  <ActivityIndicator color="#171717" />
                ) : (
                  <Text
                    className={
                      useDisabledSurface
                        ? "flex-1 text-center text-[18px] font-semibold text-secondary-label"
                        : "flex-1 text-center text-[18px] font-semibold text-black"
                    }
                  >
                    {buttonTitle}
                  </Text>
                )}
              </Pressable>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  )
}

registerRootComponent(Setup)
