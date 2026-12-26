import { userSyncService } from "@follow/store/user/store"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { KeyboardAvoidingView, KeyboardController } from "react-native-keyboard-controller"

import { SubmitButton } from "@/src/components/common/SubmitButton"
import { PlainTextField } from "@/src/components/ui/form/TextField"
import { Logo } from "@/src/components/ui/logo"
import { Text } from "@/src/components/ui/typography/Text"
import { authClient } from "@/src/lib/auth"
import { useReadableContainerStyle } from "@/src/lib/responsive"

export function ReaderLogin({ origin }: { origin: string }) {
  const { t } = useTranslation()
  const contentWidthStyle = useReadableContainerStyle(480)
  const [password, setPassword] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")

  const submit = async () => {
    if (!password || pending) return
    setPending(true)
    setError("")
    void KeyboardController.dismiss()
    try {
      // Keep the Expo client's cookie storage and refresh hooks for password-only login.
      const result = await authClient.$fetch("/sign-in/email", {
        method: "POST",
        body: { password },
      })
      if (result.error?.status === 401) {
        setError(t("login.reader_wrong_password"))
      } else if (result.error?.status === 429) {
        setError(t("auth.error.too_many_requests", { ns: "common" }))
      } else if (result.error || !(await userSyncService.whoami())?.user) {
        setError(t("auth.error.sign_in_failed", { ns: "common" }))
      }
    } catch {
      setError(t("auth.error.sign_in_failed", { ns: "common" }))
    } finally {
      setPending(false)
    }
  }

  return (
    <KeyboardAvoidingView behavior="padding" className="flex-1 justify-center px-6">
      <View style={contentWidthStyle} className="gap-6">
        <View className="items-center gap-2">
          <Logo width={64} height={64} />
          <Text className="mt-2 text-3xl font-semibold text-label">Folo Free</Text>
          <Text className="text-secondary-label">{new URL(origin).host}</Text>
        </View>
        <View className="gap-4">
          <View className="h-14 flex-row rounded-2xl bg-secondary-system-background px-4">
            <PlainTextField
              testID="login-password-input"
              accessibilityLabel={t("login.password")}
              placeholder={t("login.password")}
              autoComplete="current-password"
              textContentType="password"
              importantForAutofill="yes"
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              editable={!pending}
              returnKeyType="go"
              value={password}
              onChangeText={(value) => {
                setPassword(value)
                setError("")
              }}
              onSubmitEditing={submit}
            />
          </View>
          {!!error && (
            <Text accessibilityLiveRegion="polite" className="text-center text-sm text-red">
              {error}
            </Text>
          )}
          <SubmitButton
            testID="login-submit"
            title={t("login.reader_enter")}
            accessibilityState={{ disabled: !password || pending, busy: pending }}
            onPress={submit}
            disabled={!password}
            isLoading={pending}
            highContrast
          />
        </View>
      </View>
    </KeyboardAvoidingView>
  )
}
