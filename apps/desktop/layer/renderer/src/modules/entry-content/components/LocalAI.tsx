import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { useActionLanguage } from "~/atoms/settings/general"

type Action = "summary" | "translation"
type AIProviderInfo = { id: string; label: string; model: string; configured: boolean }
type Settings = {
  languages: Record<string, string>
  preferences: Record<Action, string>
  provider?: string
  providers?: AIProviderInfo[]
}
type SettingsChange = { action: Action; language: string } | { provider: string }
type TranslationRangeResult = {
  title: string
  html: string
  cached: boolean
  total: number
  translatedCount: number
  done: boolean
  nextStart: number | null
}
export type BilingualArticle = { id: string; title: string; html: string }

const CHUNK_SIZE = 6

async function settings(change?: SettingsChange): Promise<Settings> {
  const response = await fetch(
    "/local/ai-languages",
    change && {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(change),
    },
  )
  if (response.status === 401) window.location.assign("/login")
  if (!response.ok) throw new Error("Language settings unavailable")
  return response.json()
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const json = (await response.json()) as { message?: unknown }
    return typeof json.message === "string" ? json.message : ""
  } catch {
    return ""
  }
}

function findScrollContainer(node: HTMLElement | null): HTMLElement | null {
  let current = node?.parentElement ?? null
  while (current) {
    const style = window.getComputedStyle(current)
    if (/auto|scroll/.test(style.overflowY) && current.scrollHeight > current.clientHeight) {
      return current
    }
    current = current.parentElement
  }
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null
}

export function LocalAI({
  entryId,
  onTranslation,
}: {
  entryId: string
  onTranslation: (article?: BilingualArticle) => void
}) {
  const { t } = useTranslation()
  const fallback = useActionLanguage()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const requestRef = useRef<AbortController | undefined>(undefined)
  const translationAbortRef = useRef<AbortController | undefined>(undefined)
  const completedChunksRef = useRef<Set<number>>(new Set())
  const inFlightChunksRef = useRef<Set<number>>(new Set())
  const sessionRef = useRef(0)
  const progressRef = useRef<{ total: number; translatedCount: number; done: boolean } | null>(null)
  const onTranslationRef = useRef(onTranslation)

  useEffect(() => {
    onTranslationRef.current = onTranslation
  }, [onTranslation])

  const [config, setConfig] = useState<Settings>()
  const [summary, setSummary] = useState("")
  const [translated, setTranslated] = useState(false)
  const [progress, setProgress] = useState<{
    total: number
    translatedCount: number
    done: boolean
  } | null>(null)
  const [error, setError] = useState("")
  const [cached, setCached] = useState(false)
  const [busy, setBusy] = useState<Action | "saving">()

  useEffect(() => {
    progressRef.current = progress
  }, [progress])

  const cancelTranslation = useCallback(() => {
    sessionRef.current += 1
    translationAbortRef.current?.abort()
    translationAbortRef.current = undefined
    completedChunksRef.current.clear()
    inFlightChunksRef.current.clear()
    progressRef.current = null
    setProgress(null)
  }, [])

  useEffect(() => {
    return () => {
      requestRef.current?.abort()
      translationAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    let current = true
    settings()
      .then((value) => {
        if (current) setConfig(value)
      })
      .catch(() => {
        if (current) setError(t("local_language_error"))
      })
    return () => {
      current = false
    }
  }, [t])

  const active = (action: Action) => (action === "summary" ? !!summary : translated)
  const clear = (action: Action) => {
    setCached(false)
    setError("")
    if (action === "summary") setSummary("")
    else {
      cancelTranslation()
      setTranslated(false)
      onTranslationRef.current()
    }
  }
  const change = async (action: Action, language: string) => {
    setBusy("saving")
    try {
      const next = await settings({ action, language })
      setConfig(next)
      clear(action)
    } catch {
      setError(t("local_language_error"))
    } finally {
      setBusy(undefined)
    }
  }
  const changeProvider = async (provider: string) => {
    setBusy("saving")
    try {
      const next = await settings({ provider })
      setConfig(next)
      clear("summary")
      clear("translation")
    } catch {
      setError(t("local_language_error"))
    } finally {
      setBusy(undefined)
    }
  }

  const requestChunk = useCallback(
    async (start: number, { isPrefetch = false }: { isPrefetch?: boolean } = {}) => {
      if (!config) return
      if (completedChunksRef.current.has(start) || inFlightChunksRef.current.has(start)) return
      if (progressRef.current?.done) return

      const currentSession = sessionRef.current
      if (!translationAbortRef.current || translationAbortRef.current.signal.aborted) {
        translationAbortRef.current = new AbortController()
      }
      const { signal } = translationAbortRef.current

      inFlightChunksRef.current.add(start)
      if (!isPrefetch) {
        setError("")
        setBusy("translation")
      }

      try {
        const language = config.preferences.translation || fallback
        const response = await fetch("/local/ai", {
          method: "POST",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: entryId,
            action: "translation",
            language,
            provider: config.provider,
            start,
            count: CHUNK_SIZE,
            includeTitle: true,
          }),
        })
        if (response.status === 401) {
          window.location.assign("/login")
          return
        }
        if (!response.ok) {
          if (signal.aborted || sessionRef.current !== currentSession) return
          if (!isPrefetch || !progressRef.current) {
            if (response.status === 503) setError(t("local_ai_setup"))
            else {
              const detail = await readErrorMessage(response)
              setError(detail ? `${t("local_ai_error")} (${detail})` : t("local_ai_error"))
            }
          }
          return
        }
        const result = (await response.json()) as TranslationRangeResult
        if (signal.aborted || sessionRef.current !== currentSession) return

        completedChunksRef.current.add(start)
        if (result.done) {
          for (let i = 0; i < result.total; i += CHUNK_SIZE) {
            completedChunksRef.current.add(i)
          }
        }
        const nextProgress = {
          total: result.total,
          translatedCount: result.translatedCount,
          done: result.done,
        }
        progressRef.current = nextProgress
        setProgress(nextProgress)
        onTranslationRef.current({ id: entryId, html: result.html, title: result.title })
        setTranslated(true)
        if (start === 0) setCached(result.cached)

        if (!isPrefetch && !result.done) {
          const nextSequential = start + CHUNK_SIZE
          const prefetchTarget =
            nextSequential < result.total
              ? nextSequential
              : result.nextStart !== null
                ? Math.floor(result.nextStart / CHUNK_SIZE) * CHUNK_SIZE
                : null
          if (
            prefetchTarget !== null &&
            prefetchTarget < result.total &&
            !completedChunksRef.current.has(prefetchTarget) &&
            !inFlightChunksRef.current.has(prefetchTarget)
          ) {
            void requestChunk(prefetchTarget, { isPrefetch: true })
          }
        }
      } catch {
        if (!signal.aborted && sessionRef.current === currentSession && !isPrefetch) {
          setError(t("local_ai_error"))
        }
      } finally {
        inFlightChunksRef.current.delete(start)
        if (sessionRef.current === currentSession && inFlightChunksRef.current.size === 0) {
          setBusy((prev) => (prev === "translation" ? undefined : prev))
        }
      }
    },
    [config, entryId, fallback, t],
  )

  useEffect(() => {
    if (!translated || !progress || progress.done || progress.total <= 0) return
    let ticking = false
    const handleScroll = () => {
      if (ticking) return
      ticking = true
      window.requestAnimationFrame(() => {
        ticking = false
        const current = progressRef.current
        if (!current || current.done || current.total <= 0) return
        const scroller = findScrollContainer(rootRef.current)
        if (!scroller) return
        const maxScroll = Math.max(1, scroller.scrollHeight - scroller.clientHeight)
        const ratio = Math.max(0, Math.min(1, scroller.scrollTop / maxScroll))
        const targetIndex = Math.min(current.total - 1, Math.floor(ratio * current.total))
        const chunkStart = Math.floor(targetIndex / CHUNK_SIZE) * CHUNK_SIZE
        void requestChunk(chunkStart)
        const prefetchStart = chunkStart + CHUNK_SIZE
        if (prefetchStart < current.total) {
          void requestChunk(prefetchStart, { isPrefetch: true })
        }
      })
    }
    document.addEventListener("scroll", handleScroll, { passive: true, capture: true })
    return () => {
      document.removeEventListener("scroll", handleScroll, true)
    }
  }, [progress, requestChunk, translated])

  const run = async (action: Action) => {
    if (active(action)) return clear(action)
    if (action === "translation") {
      setCached(false)
      void requestChunk(0)
      return
    }
    setError("")
    setCached(false)
    setBusy(action)
    try {
      requestRef.current = new AbortController()
      const language = config?.preferences[action] || fallback
      const response = await fetch("/local/ai", {
        method: "POST",
        signal: requestRef.current.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: entryId, action, language, provider: config?.provider }),
      })
      if (response.status === 401) {
        window.location.assign("/login")
        return
      }
      if (!response.ok) {
        if (response.status === 503) setError(t("local_ai_setup"))
        else {
          const detail = await readErrorMessage(response)
          setError(detail ? `${t("local_ai_error")} (${detail})` : t("local_ai_error"))
        }
        return
      }
      const result = await response.json()
      if (requestRef.current.signal.aborted) return
      setSummary(result.text)
      setCached(result.cached)
    } catch {
      if (!requestRef.current?.signal.aborted) setError(t("local_ai_error"))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <div ref={rootRef} className="my-5 print:hidden">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {(["summary", "translation"] as const).map((action) => {
          const selected = config?.preferences[action] || ""
          const label =
            action === "summary" ? t("local_summary_language") : t("local_translation_language")
          return (
            <div key={action} className="flex items-center rounded-lg bg-fill-tertiary">
              <button
                type="button"
                data-testid={`local-${action}`}
                disabled={!!busy || !config}
                aria-pressed={active(action)}
                className="flex items-center gap-1.5 rounded-l-lg px-3 py-2 text-text-secondary hover:bg-fill-secondary aria-pressed:bg-orange/10 aria-pressed:text-orange"
                onClick={() => run(action)}
              >
                <i
                  className={
                    action === "summary" ? "i-mgc-magic-1-cute-re" : "i-mgc-translate-cute-re"
                  }
                />
                {action === "summary" ? t("local_summary") : t("local_translation")}
              </button>
              <label
                className="relative flex items-center gap-1 border-l border-fill-secondary px-2 text-xs text-text-secondary focus-within:ring-2"
                title={label}
              >
                {config?.languages[selected || fallback] || selected || fallback}
                <span aria-hidden="true" className="text-[10px]">
                  ▾
                </span>
                <select
                  className="absolute inset-0 size-full cursor-pointer opacity-0"
                  data-testid={`local-${action}-language`}
                  aria-label={label}
                  value={selected}
                  disabled={!!busy || !config}
                  onChange={(e) => change(action, e.target.value)}
                >
                  <option value="">
                    {t("local_follow_language")} ({fallback})
                  </option>
                  {Object.entries(config?.languages || {}).map(([code, name]) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )
        })}
        {config?.providers?.length ? (
          <label
            className="relative ml-1 flex items-center gap-1 rounded-lg bg-fill-tertiary px-2.5 py-2 text-xs text-text-secondary hover:bg-fill-secondary focus-within:ring-2"
            title={t("local_ai_provider")}
          >
            {config.providers.find((item) => item.id === config.provider)?.label ||
              config.provider ||
              "AI"}
            <span aria-hidden="true" className="text-[10px]">
              ▾
            </span>
            <select
              className="absolute inset-0 size-full cursor-pointer opacity-0"
              data-testid="local-ai-provider"
              aria-label={t("local_ai_provider")}
              value={config.provider || ""}
              disabled={!!busy || !config}
              onChange={(e) => changeProvider(e.target.value)}
            >
              {config.providers.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                  {item.configured ? "" : ` (${t("local_ai_unconfigured")})`}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {progress && !progress.done && translated && (
          <span className="ml-1 text-xs text-text-tertiary">
            {progress.translatedCount}/{progress.total}
          </span>
        )}
        {cached && (
          <span className="ml-1 text-xs text-text-tertiary">{t("local_cached")}</span>
        )}
      </div>
      {error && (
        <button
          type="button"
          className="mt-3 text-sm text-red"
          onClick={() => (config ? setError("") : window.location.reload())}
        >
          {error}
        </button>
      )}
      {busy && busy !== "saving" && (
        <div role="status" className="mt-3 text-sm text-text-secondary">
          {busy === "translation" && progress && !progress.done
            ? `${t("local_working")} (${progress.translatedCount}/${progress.total})`
            : t("local_working")}
        </div>
      )}
      {summary && (
        <div
          role="status"
          dir="auto"
          className="mt-3 whitespace-pre-wrap rounded-xl bg-fill-quaternary px-4 py-3 text-[0.94rem] leading-7 text-text"
        >
          {summary}
        </div>
      )}
    </div>
  )
}
