import { useEffect, useRef, useState } from "react"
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
export type BilingualArticle = { id: string; title: string; html: string }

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

export function LocalAI({
  entryId,
  onTranslation,
}: {
  entryId: string
  onTranslation: (article?: BilingualArticle) => void
}) {
  const { t } = useTranslation()
  const fallback = useActionLanguage()
  const requestRef = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => requestRef.current?.abort(), [])
  const [config, setConfig] = useState<Settings>()
  const [summary, setSummary] = useState("")
  const [translated, setTranslated] = useState(false)
  const [error, setError] = useState("")
  const [cached, setCached] = useState(false)
  const [busy, setBusy] = useState<Action | "saving">()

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
      setTranslated(false)
      onTranslation()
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
  const run = async (action: Action) => {
    if (active(action)) return clear(action)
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
        setError(response.status === 503 ? t("local_ai_setup") : t("local_ai_error"))
        return
      }
      const result = await response.json()
      if (requestRef.current.signal.aborted) return
      if (action === "summary") setSummary(result.text)
      else {
        onTranslation({ id: entryId, html: result.html, title: result.title })
        setTranslated(true)
      }
      setCached(result.cached)
    } catch {
      setError(t("local_ai_error"))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <div className="my-5 print:hidden">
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
          {t("local_working")}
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
