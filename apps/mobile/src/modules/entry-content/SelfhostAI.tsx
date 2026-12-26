import { cn } from "@follow/utils"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useAtom, useAtomValue } from "jotai"
import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Pressable, View } from "react-native"

import { useActionLanguage, useGeneralSettingKey } from "@/src/atoms/settings/general"
import { Select } from "@/src/components/ui/form/Select"
import { Text } from "@/src/components/ui/typography/Text"
import { followClient } from "@/src/lib/api-client"
import { toast } from "@/src/lib/toast"

import { useEntryContentContext } from "./ctx"
import { EntrySummaryContent } from "./EntryAISummary"
import {
  getChunkStartForRatio,
  getPendingChunksForScroll,
  getPrefetchChunkStart,
  SELFHOST_TRANSLATION_CHUNK_SIZE,
} from "./selfhost-translation"

type Action = "summary" | "translation"
type AIProviderInfo = { id: string; label: string; model: string; configured: boolean }
type Languages = {
  languages: Record<string, string>
  preferences: Record<Action, string>
  provider?: string
  providers?: AIProviderInfo[]
}
type PreferenceUpdate = { action: Action; language: string } | { provider: string }
export type BilingualEntry = { title: string; html: string }
type BilingualRangeEntry = BilingualEntry & {
  total: number
  translatedCount: number
  done: boolean
  nextStart: number | null
  cached?: boolean
}
type TranslationState = {
  title: string
  html: string
  total: number
  translatedCount: number
  done: boolean
}

const settingsKey = ["selfhost-ai-languages"] as const
const settingsPath = "/local/ai-languages"

const isAbortError = (error: unknown) =>
  (error instanceof Error && (error.name === "AbortError" || error.name === "CanceledError")) ||
  (typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError")

export const SelfhostAI = ({
  entryId,
  scrollRatio = 0,
  onTranslation,
}: {
  entryId: string
  scrollRatio?: number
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

  const [translated, setTranslated] = useState<TranslationState | null>(null)
  const [translating, setTranslating] = useState(false)
  const [translationError, setTranslationError] = useState<string | null>(null)

  const completedChunksRef = useRef<Set<number>>(new Set())
  const inFlightRef = useRef<Set<number>>(new Set())
  const abortRef = useRef<AbortController | null>(null)
  const sessionKeyRef = useRef<string>("")
  const announcedShowRef = useRef<boolean>(false)
  const scrollRatioRef = useRef<number>(scrollRatio)
  const translatedRef = useRef<TranslationState | null>(null)
  const onTranslationRef = useRef(onTranslation)

  useEffect(() => {
    scrollRatioRef.current = scrollRatio
  }, [scrollRatio])

  useEffect(() => {
    translatedRef.current = translated
  }, [translated])

  useEffect(() => {
    onTranslationRef.current = onTranslation
  }, [onTranslation])

  const resetTranslationState = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    completedChunksRef.current.clear()
    inFlightRef.current.clear()
    announcedShowRef.current = false
    setTranslated(null)
    setTranslating(false)
    setTranslationError(null)
    onTranslationRef.current(undefined)
  }, [])

  const save = useMutation({
    mutationFn: (body: PreferenceUpdate) =>
      followClient.request<Languages>(settingsPath, { method: "PATCH", body }),
    onSuccess: (next, variables) => {
      if ("provider" in variables || variables.action === "translation") {
        setShowTranslation(false)
        resetTranslationState()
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
  const sessionKey = `${entryId}|${target}|${provider}`

  useEffect(() => {
    if (sessionKeyRef.current && sessionKeyRef.current !== sessionKey) {
      resetTranslationState()
    }
    sessionKeyRef.current = sessionKey
  }, [sessionKey, resetTranslationState])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [])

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

  const requestChunk = useCallback(
    async (start: number, { isPrefetch = false }: { isPrefetch?: boolean } = {}) => {
      if (!ready || !showTranslation) return
      if (completedChunksRef.current.has(start) || inFlightRef.current.has(start)) return

      const currentKey = sessionKeyRef.current
      if (!abortRef.current || abortRef.current.signal.aborted) {
        abortRef.current = new AbortController()
      }
      const { signal } = abortRef.current

      inFlightRef.current.add(start)
      if (!isPrefetch) {
        setTranslating(true)
        setTranslationError(null)
      }

      try {
        const res = (
          await followClient.request<{ data: BilingualRangeEntry }>("/ai/translation", {
            method: "POST",
            body: {
              id: entryId,
              language: target,
              start,
              count: SELFHOST_TRANSLATION_CHUNK_SIZE,
              includeTitle: true,
            },
            timeout: 90000,
            signal,
          })
        ).data

        if (signal.aborted || sessionKeyRef.current !== currentKey) return

        completedChunksRef.current.add(start)
        if (res.done) {
          for (let i = 0; i < res.total; i += SELFHOST_TRANSLATION_CHUNK_SIZE) {
            completedChunksRef.current.add(i)
          }
        }

        const nextState: TranslationState = {
          title: res.title,
          html: res.html,
          total: res.total,
          translatedCount: res.translatedCount,
          done: res.done,
        }
        const shouldNotify =
          translatedRef.current?.html !== res.html || translatedRef.current?.title !== res.title
        setTranslated(nextState)
        if (shouldNotify) {
          onTranslationRef.current({ title: res.title, html: res.html })
        }
        setTranslationError(null)

        if (!res.done && !isPrefetch) {
          const prefetchStart = getPrefetchChunkStart(start, res.total, res.nextStart)
          if (
            prefetchStart !== null &&
            prefetchStart > start &&
            !completedChunksRef.current.has(prefetchStart) &&
            !inFlightRef.current.has(prefetchStart)
          ) {
            void requestChunk(prefetchStart, { isPrefetch: true })
          }
        }
      } catch (error) {
        if (signal.aborted || isAbortError(error) || sessionKeyRef.current !== currentKey) return
        const message = error instanceof Error ? error.message : ""
        if (!isPrefetch || !translatedRef.current) {
          const fallbackMessage = t("ai.translation_error")
          const fullMessage = message ? `${fallbackMessage} (${message})` : fallbackMessage
          setTranslationError(fullMessage)
          toast.error(fullMessage)
        }
      } finally {
        inFlightRef.current.delete(start)
        if (sessionKeyRef.current === currentKey && inFlightRef.current.size === 0) {
          setTranslating(false)
        }
      }
    },
    [entryId, ready, showTranslation, t, target],
  )

  useEffect(() => {
    if (!showTranslation) {
      announcedShowRef.current = false
      abortRef.current?.abort()
      abortRef.current = null
      inFlightRef.current.clear()
      setTranslating(false)
      onTranslationRef.current(undefined)
      return
    }
    if (!ready) return

    const existing = translatedRef.current
    if (existing) {
      onTranslationRef.current({ title: existing.title, html: existing.html })
      if (!existing.done) {
        const start = getChunkStartForRatio(scrollRatioRef.current, existing.total)
        void requestChunk(start)
      }
      return
    }

    if (!announcedShowRef.current) {
      announcedShowRef.current = true
      toast.info(t("ai.translating"))
    }
    void requestChunk(0)
  }, [ready, requestChunk, showTranslation, t])

  useEffect(() => {
    if (!showTranslation || !ready || !translated || translated.done || translated.total <= 0) {
      return
    }
    const timer = setTimeout(() => {
      const { visible, prefetch } = getPendingChunksForScroll(
        scrollRatio,
        translated.total,
        completedChunksRef.current,
        inFlightRef.current,
      )
      if (visible !== null) void requestChunk(visible)
      if (prefetch !== null) void requestChunk(prefetch, { isPrefetch: true })
    }, 150)
    return () => clearTimeout(timer)
  }, [ready, requestChunk, scrollRatio, showTranslation, translated])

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

  const retryTranslation = () => {
    const start =
      translated && translated.total > 0
        ? getChunkStartForRatio(scrollRatioRef.current, translated.total)
        : 0
    completedChunksRef.current.delete(start)
    void requestChunk(start)
  }

  return (
    <View className="gap-2">
      <View className="flex-row flex-wrap gap-2">
        {(["summary", "translation"] as const).map((action) => {
          const isSummary = action === "summary"
          const active = isSummary ? showSummary : showTranslation
          const language = config?.preferences[action] ?? ""
          return (
            <View
              key={action}
              className="grow basis-[150px] flex-row items-center overflow-hidden rounded-xl bg-quaternary-system-fill"
            >
              <Pressable
                testID={`reader-${action}`}
                accessibilityRole="button"
                accessibilityState={{ selected: active, disabled: busy }}
                disabled={busy}
                className={cn(
                  "min-h-11 min-w-[56px] flex-1 items-center justify-center px-2.5",
                  active && "bg-accent/10",
                )}
                onPress={() =>
                  isSummary ? setSummaryOverride(!active) : setShowTranslation(!active)
                }
              >
                <Text
                  className={cn("text-sm font-semibold text-label", active && "text-accent")}
                  numberOfLines={1}
                >
                  {isSummary
                    ? t("ai.summary")
                    : !isSummary && showTranslation && translating
                      ? translated
                        ? `${t("ai.original")} ${translated.translatedCount}/${translated.total}`
                        : t("ai.translating")
                      : active
                        ? t("ai.original")
                        : t("ai.translate")}
                </Text>
              </Pressable>
              <View className="h-5 w-px shrink-0 bg-opaque-separator/40" />
              <Select
                key={save.isError ? "retry" : "select"}
                triggerTestID={`reader-${action}-language`}
                autoWidth
                wrapperClassName="h-11 max-w-[120px] px-2"
                textClassName="text-sm"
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
        {providerOptions.length > 0 && (
          <View className="flex-row items-center rounded-xl bg-quaternary-system-fill">
            <Select
              key={save.isError ? "provider-retry" : "provider-select"}
              triggerTestID="reader-ai-provider"
              autoWidth
              wrapperClassName="h-11 max-w-52 px-3"
              textClassName="text-sm"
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
          <Text className="text-sm text-accent">{t("ai.language_error")}</Text>
        </Pressable>
      )}
      {showTranslation && translationError && (
        <Pressable onPress={retryTranslation}>
          <Text className="text-sm text-accent">{translationError}</Text>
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
