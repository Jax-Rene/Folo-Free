import { cn } from "@follow/utils"
import type {
  BilingualEntry,
  TranslationProgress,
  TranslationResult,
} from "@follow/utils/selfhost-translation"
import { translateArticle } from "@follow/utils/selfhost-translation"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useAtom, useAtomValue } from "jotai"
import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { LayoutChangeEvent } from "react-native"
import { Pressable, useWindowDimensions, View } from "react-native"

import { useActionLanguage, useGeneralSettingKey } from "@/src/atoms/settings/general"
import { useUISettingKey } from "@/src/atoms/settings/ui"
import { Select } from "@/src/components/ui/form/Select"
import { Text } from "@/src/components/ui/typography/Text"
import { followClient } from "@/src/lib/api-client"
import { toast } from "@/src/lib/toast"

import { useEntryContentContext } from "./ctx"
import { EntrySummaryContent } from "./EntryAISummary"

type Action = "summary" | "translation"
type AIProviderInfo = { id: string; label: string; model: string; configured: boolean }
type Languages = {
  languages: Record<string, string>
  preferences: Record<Action, string>
  provider?: string
  providers?: AIProviderInfo[]
}
type PreferenceUpdate = { action: Action; language: string } | { provider: string }

const settingsKey = ["selfhost-ai-languages"] as const
const settingsPath = "/local/ai-languages"
// Darken brand orange on light surfaces for WCAG AA readability while preserving #FF5C00 in dark mode.
const accentTextClass = "text-[#A83B00] dark:text-accent"

export const SelfhostAI = ({
  entryId,
  onTranslation,
}: {
  entryId: string
  onTranslation: (entry?: BilingualEntry) => void
}) => {
  const { t } = useTranslation()
  const client = useQueryClient()
  const { showAITranslationAtom, showAISummaryAtom } = useEntryContentContext()
  const [showTranslation, setShowTranslation] = useAtom(showAITranslationAtom)
  const summaryOnce = useAtomValue(showAISummaryAtom)
  const autoSummary = useGeneralSettingKey("summary")
  const [summaryOverride, setSummaryOverride] = useState<boolean>()
  const showSummary = summaryOverride ?? (autoSummary || summaryOnce)
  const appLanguage = useActionLanguage()
  const fallback = appLanguage === "fr-FR" ? "fr" : appLanguage
  const settings = useQuery({
    queryKey: settingsKey,
    queryFn: ({ signal }) => followClient.request<Languages>(settingsPath, { signal }),
    refetchOnMount: "always",
    retry: false,
  })

  const [translated, setTranslated] = useState<TranslationProgress | null>(null)
  const [translating, setTranslating] = useState(false)
  const [translationError, setTranslationError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const lastTranslationRef = useRef<BilingualEntry | null>(null)

  const save = useMutation({
    mutationFn: (body: PreferenceUpdate) =>
      followClient.request<Languages>(settingsPath, { method: "PATCH", body }),
    onSuccess: (next, variables) => {
      if ("provider" in variables || variables.action === "translation") {
        setShowTranslation(false)
      }
      client.setQueryData(settingsKey, next)
    },
  })

  // Wait for this opening of the article to pick up preferences changed in the web reader.
  const config = settings.data
  const ready = settings.isFetchedAfterMount && !!config
  const summaryLanguage = config?.preferences.summary || fallback
  const target = config?.preferences.translation || fallback
  const provider = config?.provider ?? ""

  const summary = useQuery({
    queryKey: ["selfhost-summary", entryId, summaryLanguage, provider],
    queryFn: async ({ signal }) =>
      (
        await followClient.request<{ data: string }>("/ai/summary", {
          query: { id: entryId, language: summaryLanguage },
          signal,
        })
      ).data,
    enabled: ready && showSummary,
    retry: false,
  })

  useEffect(() => {
    lastTranslationRef.current = null
    setTranslated(null)
    setTranslationError(null)
    onTranslation(undefined)
  }, [entryId, onTranslation, provider, showTranslation, target])

  useEffect(() => {
    if (!ready || !showTranslation) {
      setTranslating(false)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    setTranslating(true)
    setTranslationError(null)
    if (!lastTranslationRef.current) toast.info(t("ai.translating"))

    void translateArticle(
      signal,
      async (start, count) =>
        (
          await followClient.request<{ data: TranslationResult }>("/ai/translation", {
            method: "POST",
            body: { id: entryId, language: target, start, count, includeTitle: true },
            timeout: 90000,
            signal,
          })
        ).data,
      (result) => {
        if ("total" in result) setTranslated(result)
        const { title, html } = result
        if (
          lastTranslationRef.current?.html !== html ||
          lastTranslationRef.current?.title !== title
        ) {
          lastTranslationRef.current = { title, html }
          onTranslation(lastTranslationRef.current)
        }
      },
    )
      .catch((error: unknown) => {
        if (signal.aborted) return
        const message = error instanceof Error ? error.message : ""
        const fallbackMessage = t("ai.translation_error")
        const fullMessage = message ? `${fallbackMessage} (${message})` : fallbackMessage
        setTranslationError(fullMessage)
        toast.error(fullMessage)
      })
      .finally(() => {
        if (!signal.aborted) setTranslating(false)
      })
    return () => controller.abort()
  }, [attempt, entryId, onTranslation, provider, ready, showTranslation, t, target])

  const options = [
    { label: t("ai.language_default"), value: "" },
    ...Object.entries(config?.languages ?? {}).map(([value, label]) => ({ value, label })),
  ]
  const providerOptions = (config?.providers ?? []).map((item) => ({
    value: item.id,
    label: item.configured ? item.label : `${item.label} (未配置)`,
  }))
  const activeProviderLabel =
    config?.providers?.find((item) => item.id === config.provider)?.label ??
    config?.provider ??
    "AI"
  const busy = !ready || save.isPending

  const retryTranslation = () => setAttempt((current) => current + 1)

  const { width: windowWidth, fontScale } = useWindowDimensions()
  const useSystemFontScaling = useUISettingKey("useSystemFontScaling")
  const [toolbarWidth, setToolbarWidth] = useState<number | null>(null)
  const handleToolbarLayout = useCallback((event: LayoutChangeEvent) => {
    const nextWidth = Math.floor(event.nativeEvent.layout.width)
    if (nextWidth > 0) {
      setToolbarWidth((prev) => (prev === nextWidth ? prev : nextWidth))
    }
  }, [])

  const actionItems = (["summary", "translation"] as const).map((action) => {
    const isSummary = action === "summary"
    const active = isSummary ? showSummary : showTranslation
    const language = config?.preferences[action] ?? ""
    const languageLabel = config?.languages[language || fallback] ?? "…"
    const actionLabel = isSummary
      ? t("ai.summary")
      : showTranslation && translating
        ? translated
          ? `${t("ai.original")} ${translated.translatedCount}/${translated.total}`
          : t("ai.translating")
        : active
          ? t("ai.original")
          : t("ai.translate")
    return { action, isSummary, active, language, languageLabel, actionLabel }
  })

  // Measure the actual reader column (including split screen). Let Yoga wrap
  // by the intrinsic text width instead of guessing the size of translated glyphs.
  const availableWidth = toolbarWidth ?? windowWidth - 32
  const textScale = useSystemFontScaling ? Math.max(fontScale, 1) : 1
  const stackGroups = availableWidth < 360 * textScale
  const stackInside = availableWidth < 218 * textScale

  return (
    <View className="gap-2">
      <View
        onLayout={handleToolbarLayout}
        className={stackGroups ? "flex-col gap-2" : "flex-row flex-wrap gap-2"}
      >
        {actionItems.map((item) => {
          const { action, isSummary, active, language, languageLabel, actionLabel } = item
          return (
            <View
              key={action}
              className={cn(
                "overflow-hidden rounded-xl bg-quaternary-system-fill",
                stackGroups ? "w-full" : "max-w-full grow",
                stackInside ? "flex-col" : "flex-row items-center",
              )}
            >
              <Pressable
                testID={`reader-${action}`}
                accessibilityRole="button"
                accessibilityLabel={actionLabel}
                accessibilityState={{ selected: active, disabled: busy }}
                disabled={busy}
                className={cn(
                  "min-h-11 items-center justify-center px-3 py-2",
                  stackInside ? "w-full" : "min-w-[56px] shrink grow self-stretch",
                  active && "bg-accent/10",
                  busy && "opacity-50",
                )}
                onPress={() =>
                  isSummary ? setSummaryOverride(!active) : setShowTranslation(!active)
                }
              >
                <Text
                  className={cn(
                    "text-center text-sm font-semibold",
                    busy ? "text-gray" : active ? accentTextClass : "text-label",
                  )}
                  ellipsizeMode="tail"
                  numberOfLines={2}
                >
                  {actionLabel}
                </Text>
              </Pressable>
              <View
                className={cn(
                  "shrink-0 bg-opaque-separator/40",
                  stackInside ? "h-px w-full" : "h-5 w-px",
                )}
              />
              <Select
                key={save.isError ? "retry" : "select"}
                triggerTestID={`reader-${action}-language`}
                autoWidth
                wrapperClassName={
                  stackInside ? "min-h-11 w-full justify-between px-3 py-2" : "min-h-11 px-2.5 py-2"
                }
                wrapperStyle={stackInside ? undefined : { maxWidth: availableWidth * 0.62 }}
                textClassName={cn("text-sm", !busy && accentTextClass)}
                value={language}
                displayValue={languageLabel}
                options={options}
                disabled={busy}
                onValueChange={(value) => {
                  if (value !== language) save.mutate({ action, language: value })
                }}
              />
            </View>
          )
        })}
        {providerOptions.length > 0 && (
          <View className="max-w-full flex-row items-center self-start overflow-hidden rounded-xl bg-quaternary-system-fill">
            <Select
              key={save.isError ? "provider-retry" : "provider-select"}
              triggerTestID="reader-ai-provider"
              autoWidth
              wrapperClassName="min-h-11 px-3 py-2"
              wrapperStyle={{ maxWidth: availableWidth }}
              textClassName={cn("text-sm", !busy && accentTextClass)}
              value={provider}
              displayValue={activeProviderLabel}
              options={providerOptions}
              disabled={busy}
              onValueChange={(value) => {
                if (value && value !== provider) save.mutate({ provider: value })
              }}
            />
          </View>
        )}
      </View>
      {(settings.isError || save.isError) && (
        <Pressable
          onPress={() => (save.isError ? save.mutate(save.variables) : settings.refetch())}
        >
          <Text className={cn("text-sm", accentTextClass)}>{t("ai.language_error")}</Text>
        </Pressable>
      )}
      {showTranslation && translationError && (
        <Pressable onPress={retryTranslation}>
          <Text className={cn("text-sm", accentTextClass)}>{translationError}</Text>
        </Pressable>
      )}
      {showSummary && ready && (
        <EntrySummaryContent
          text={summary.data}
          pending={summary.isFetching}
          error={summary.error}
          onRetry={summary.isError ? () => summary.refetch() : undefined}
        />
      )}
    </View>
  )
}
