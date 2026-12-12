import { useState } from "react"
import { useTranslation } from "react-i18next"

import { useActionLanguage } from "~/atoms/settings/general"

export function LocalAI({ entryId }: { entryId: string }) {
  const { t } = useTranslation()
  const language = useActionLanguage()
  const [active, setActive] = useState("")
  const [content, setContent] = useState("")
  const [cached, setCached] = useState(false)
  const [busy, setBusy] = useState(false)
  const run = async (action: string) => {
    if (active === action && content) {
      setActive("")
      return
    }
    setActive(action)
    setContent("")
    setCached(false)
    setBusy(true)
    try {
      const response = await fetch("/local/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: entryId, action, language }),
      })
      if (response.status === 401) {
        window.location.assign("/login")
        return
      }
      if (!response.ok) {
        setContent(response.status === 503 ? t("local_ai_setup") : t("local_ai_error"))
        return
      }
      const result = await response.json()
      setContent(result.text)
      setCached(result.cached)
    } catch {
      setContent(t("local_ai_error"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="my-5 print:hidden">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {["summary", "translation"].map((action) => (
          <button
            key={action}
            type="button"
            data-testid={`local-${action}`}
            disabled={busy}
            aria-pressed={active === action}
            className="flex items-center gap-1.5 rounded-lg bg-fill-tertiary px-3 py-1.5 text-text-secondary hover:bg-fill-secondary aria-pressed:bg-orange/10 aria-pressed:text-orange"
            onClick={() => run(action)}
          >
            <i
              className={action === "summary" ? "i-mgc-magic-1-cute-re" : "i-mgc-translate-cute-re"}
            />
            {action === "summary" ? t("local_summary") : t("local_translation")}
          </button>
        ))}
        <span className="ml-1 text-xs text-text-tertiary">
          DeepSeek · {language}
          {cached && ` · ${t("local_cached")}`}
        </span>
      </div>
      {active && (
        <div
          role="status"
          className="mt-3 whitespace-pre-wrap rounded-xl bg-fill-quaternary px-4 py-3 text-[0.94rem] leading-7 text-text"
        >
          {busy ? t("local_working") : content}
        </div>
      )}
    </div>
  )
}
