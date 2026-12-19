import { cn } from "@follow/utils"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useAtom, useAtomValue } from "jotai"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Pressable, View } from "react-native"

import { useActionLanguage, useGeneralSettingKey } from "@/src/atoms/settings/general"
import { Select } from "@/src/components/ui/form/Select"
import { Text } from "@/src/components/ui/typography/Text"
import { followClient } from "@/src/lib/api-client"

import { useEntryContentContext } from "./ctx"
import { EntrySummaryContent } from "./EntryAISummary"

type Action = "summary" | "translation"
type Languages = {
  languages: Record<string, string>
  preferences: Record<Action, string>
  provider?: string
}
export type BilingualEntry = { title: string; html: string }
const settingsKey = ["selfhost-ai-languages"] as const
const settingsPath = "/local/ai-languages"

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
  const save = useMutation({
    mutationFn: (body: { action: Action; language: string }) =>
      followClient.request<Languages>(settingsPath, { method: "PATCH", body }),
    onSuccess: (next, { action }) => {
      if (action === "translation") setShowTranslation(false)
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
  const translation = useQuery({
    queryKey: ["selfhost-translation", entryId, target, provider],
    queryFn: async ({ signal }) =>
      (
        await followClient.request<{ data: BilingualEntry }>("/ai/translation", {
          method: "POST",
          body: { id: entryId, language: target },
          timeout: 180000,
          signal,
        })
      ).data,
    enabled: ready && showTranslation,
    retry: false,
    gcTime: 60000,
  })
  useEffect(() => {
    onTranslation(showTranslation ? translation.data : undefined)
  }, [showTranslation, translation.data, onTranslation])

  const options = [
    { label: t("ai.language_default"), value: "" },
    ...Object.entries(config?.languages ?? {}).map(([value, label]) => ({ value, label })),
  ]
  return (
    <View className="gap-2">
      <View className="flex-row flex-wrap gap-2">
        {(["summary", "translation"] as const).map((action) => {
          const isSummary = action === "summary"
          const active = isSummary ? showSummary : showTranslation
          const language = config?.preferences[action] ?? ""
          const busy = !ready || save.isPending
          return (
            <View
              key={action}
              className="grow basis-[150px] flex-row items-center justify-between rounded-xl bg-quaternary-system-fill"
            >
              <Pressable
                testID={`reader-${action}`}
                accessibilityRole="button"
                accessibilityState={{ selected: active, disabled: busy }}
                disabled={busy}
                className={cn(
                  "min-h-11 grow items-center justify-center rounded-xl px-2",
                  active && "bg-accent/10",
                )}
                onPress={() =>
                  isSummary ? setSummaryOverride(!active) : setShowTranslation(!active)
                }
              >
                <Text className={cn("text-sm font-semibold text-label", active && "text-accent")}>
                  {isSummary ? t("ai.summary") : active ? t("ai.original") : t("ai.translate")}
                </Text>
              </Pressable>
              <Select
                key={save.isError ? "retry" : "select"}
                triggerTestID={`reader-${action}-language`}
                wrapperClassName="h-11 w-24 pl-1 pr-1"
                value={language}
                displayValue={config?.languages[language || fallback] ?? "…"}
                options={options}
                disabled={busy}
                onValueChange={(value) => {
                  if (value !== language) save.mutate({ action, language: value })
                }}
              />
            </View>
          )
        })}
      </View>
      {(settings.isError || save.isError) && (
        <Pressable
          onPress={() => (save.isError ? save.mutate(save.variables) : settings.refetch())}
        >
          <Text className="text-sm text-accent">{t("ai.language_error")}</Text>
        </Pressable>
      )}
      {showTranslation && translation.isFetching && (
        <Text className="text-sm text-secondary-label">{t("ai.translating")}</Text>
      )}
      {showTranslation && translation.isError && (
        <Pressable onPress={() => translation.refetch()}>
          <Text className="text-sm text-accent">{t("ai.translation_error")}</Text>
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
