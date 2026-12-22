const $ = (selector) => document.querySelector(selector)
const dialog = $("dialog")
const list = $("#list")
const source = $("#source")
const statusBox = $("#status")
const pageSize = 30
let filter = "all"
let cursor
let generation = 0
let current
let aiRequest
let translationAbort
let translationState
const translationChunkSize = 6
async function request(path, method = "GET", body, signal) {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  })
  if (res.status === 401) location.replace("/login")
  if (!res.ok) {
    if (res.status === 503) {
      throw new Error("请先在服务器配置 AI 密钥（GEMINI_API_KEY 或 DEEPSEEK_API_KEY）。")
    }
    let detail = ""
    try {
      const errJson = await res.json()
      if (errJson && typeof errJson.message === "string") detail = errJson.message
    } catch {
      /* ignore */
    }
    throw new Error(detail ? `请求失败：${detail}` : "请求失败，请重试。")
  }
  const json = await res.json()
  return json.data ?? json
}
function showError(e) {
  statusBox.textContent = e.message
}
function meta(row) {
  const date = new Date(row.entries.publishedAt)
  return [
    row.feeds.title,
    date.toLocaleDateString("zh-CN", { month: "short", day: "numeric" }),
    row.collections && "★ 已收藏",
  ]
    .filter(Boolean)
    .join(" · ")
}
function element(tag, text, cls) {
  const el = document.createElement(tag)
  el.textContent = text
  if (cls) el.className = cls
  return el
}
function render(row) {
  const button = element("button", "", "item")
  button.classList.toggle("seen", row.read)
  button.append(
    element("span", meta(row), "meta"),
    element("strong", row.entries.title),
    element("span", row.entries.description, "preview"),
  )
  button.onclick = async () => {
    button.disabled = true
    try {
      const item = await request("/entries?id=" + encodeURIComponent(row.entries.id))
      if (!button.isConnected) return
      current = { item, button }
      $("#byline").textContent = meta(item)
      $("h1").textContent = item.entries.title
      // Only the server-sanitized feed body is HTML. Other fields use textContent.
      $("#content").innerHTML = item.entries.content
      $("#original").href = item.entries.url
      $("output").textContent = ""
      $("#abstract").textContent = ""
      $("#translated-title").textContent = ""
      for (const button of aiButtons) button.setAttribute("aria-pressed", "false")
      loadLanguages()
      controls()
      history.pushState({ article: true }, "", "#article")
      dialog.showModal()
      dialog.scrollTop = 0
      if (!item.read) await mark(current, true)
    } catch (e) {
      if (dialog.open) $("output").textContent = e.message
      else showError(e)
    } finally {
      button.disabled = false
    }
  }
  return button
}
async function load(append = false) {
  const version = ++generation
  if (!append) {
    cursor = undefined
    list.replaceChildren()
  }
  $("#more").hidden = true
  statusBox.textContent = "正在读取…"
  const query = { limit: pageSize, feedId: source.value || undefined, publishedAfter: cursor }
  if (filter === "unread") query.read = false
  if (filter === "saved") query.isCollection = true
  const rows = await request("/entries", "POST", query)
  if (version !== generation) return
  list.append(...rows.map(render))
  statusBox.textContent = list.children.length || !$("#empty").hidden ? "" : "暂无文章"
  const last = rows.at(-1)
  if (last) cursor = filter === "saved" ? last.collections.createdAt : last.entries.publishedAt
  $("#more").hidden = rows.length < pageSize
}
async function init() {
  const { feeds } = await request("/local/state")
  $("#empty").hidden = feeds.length > 0
  const selected = source.value
  source.options.length = 1
  for (const feed of feeds)
    source.add(new Option([feed.category, feed.title].filter(Boolean).join(" / "), feed.id))
  source.value = feeds.some((f) => String(f.id) === selected) ? selected : ""
  await load()
}
function controls() {
  const { item } = current
  $("#read").textContent = item.read ? "标为未读" : "标为已读"
  $("#save").textContent = item.collections ? "★ 已收藏" : "☆ 收藏"
  $("#save").setAttribute("aria-pressed", String(!!item.collections))
}
async function mark(target, read) {
  const id = target.item.entries.id
  $("#read").disabled = true
  try {
    await request("/reads", read ? "POST" : "DELETE", read ? { entryIds: [id] } : { id })
    target.item.read = read
    if (current === target) controls()
  } finally {
    $("#read").disabled = false
  }
}
$("#read").onclick = () =>
  mark(current, !current.item.read).catch((e) => {
    $("output").textContent = e.message
  })
$("#save").onclick = async () => {
  const target = current
  $("#save").disabled = true
  try {
    const item = target.item
    await request("/collections", item.collections ? "DELETE" : "POST", { id: item.entries.id })
    item.collections = item.collections ? undefined : { createdAt: new Date().toISOString() }
    if (current === target) controls()
  } catch (e) {
    $("output").textContent = e.message
  } finally {
    $("#save").disabled = false
  }
}
const aiButtons = document.querySelectorAll("[data-ai]")
function disableAI(disabled) {
  for (const control of document.querySelectorAll(".actions button, .actions select"))
    control.disabled = disabled
}
function resetAI(button) {
  button.setAttribute("aria-pressed", "false")
  if (button.dataset.ai === "summary") $("#abstract").textContent = ""
  else {
    cancelTranslation()
    $("#translated-title").textContent = ""
    $("#content").innerHTML = current.item.entries.content
  }
}
function cancelTranslation() {
  translationAbort?.abort()
  translationAbort = undefined
  translationState = undefined
}
async function requestTranslationChunk(start, isPrefetch = false) {
  if (!translationState || !current || translationState.id !== current.item.entries.id) return
  const state = translationState
  if (state.done || state.completed.has(start) || state.inFlight.has(start)) return
  if (!translationAbort || translationAbort.signal.aborted) {
    translationAbort = new AbortController()
  }
  const signal = translationAbort.signal
  state.inFlight.add(start)
  if (!isPrefetch) {
    $("output").textContent = state.total
      ? `正在生成… (${state.translatedCount}/${state.total})`
      : "正在生成…"
  }
  try {
    const result = await request(
      "/local/ai",
      "POST",
      {
        id: state.id,
        action: "translation",
        language: $("#translation").value || "zh-CN",
        provider: $("#provider")?.value || undefined,
        start,
        count: translationChunkSize,
        includeTitle: true,
      },
      signal,
    )
    if (signal.aborted || translationState !== state) return
    state.completed.add(start)
    if (result.done) {
      for (let i = 0; i < result.total; i += translationChunkSize) state.completed.add(i)
    }
    state.total = result.total
    state.translatedCount = result.translatedCount
    state.done = result.done
    const scrollTop = dialog.scrollTop
    $("#translated-title").textContent = result.title
    // Server combines sanitized article markup with escaped plain-text translations.
    $("#content").innerHTML = result.html
    dialog.scrollTop = scrollTop
    const trButton = document.querySelector("[data-ai=translation]")
    if (trButton) trButton.setAttribute("aria-pressed", "true")
    $("output").textContent = ""
    if (!isPrefetch && !result.done) {
      const nextSequential = start + translationChunkSize
      const prefetchStart =
        nextSequential < result.total
          ? nextSequential
          : result.nextStart !== null
            ? Math.floor(result.nextStart / translationChunkSize) * translationChunkSize
            : null
      if (prefetchStart !== null && prefetchStart < result.total) {
        void requestTranslationChunk(prefetchStart, true)
      }
    }
  } catch (e) {
    if (!signal.aborted && translationState === state && !isPrefetch) {
      $("output").textContent = e.message
    }
  } finally {
    state.inFlight.delete(start)
  }
}
dialog.addEventListener(
  "scroll",
  () => {
    if (!translationState || translationState.done || !translationState.total) return
    const maxScroll = Math.max(1, dialog.scrollHeight - dialog.clientHeight)
    const ratio = Math.max(0, Math.min(1, dialog.scrollTop / maxScroll))
    const index = Math.min(translationState.total - 1, Math.floor(ratio * translationState.total))
    const chunkStart = Math.floor(index / translationChunkSize) * translationChunkSize
    void requestTranslationChunk(chunkStart, false)
    const prefetchStart = chunkStart + translationChunkSize
    if (prefetchStart < translationState.total) {
      void requestTranslationChunk(prefetchStart, true)
    }
  },
  { passive: true },
)
async function loadLanguages() {
  const target = current
  disableAI(true)
  try {
    const { languages, preferences, provider, providers } = await request("/local/ai-languages")
    if (current !== target) return
    let activeProvider = provider || ""
    const providerSelect = $("#provider")
    if (providerSelect && Array.isArray(providers)) {
      providerSelect.replaceChildren()
      for (const item of providers) {
        providerSelect.add(
          new Option(item.configured ? item.label : `${item.label}（未配置）`, item.id),
        )
      }
      providerSelect.value = activeProvider
      providerSelect.onchange = async () => {
        disableAI(true)
        $("output").textContent = ""
        try {
          const value = providerSelect.value
          const next = await request("/local/ai-languages", "PATCH", { provider: value })
          if (target !== current) return
          activeProvider = next.provider || value
          providerSelect.value = activeProvider
          for (const button of aiButtons) resetAI(button)
        } catch (e) {
          if (target !== current) return
          providerSelect.value = activeProvider
          $("output").textContent = e.message
        } finally {
          if (target === current) disableAI(false)
        }
      }
    }
    for (const button of aiButtons) {
      const action = button.dataset.ai
      const select = $("#" + action)
      select.replaceChildren(new Option("默认简中", ""))
      for (const [code, label] of Object.entries(languages)) select.add(new Option(label, code))
      select.value = preferences[action]
      select.onchange = async () => {
        disableAI(true)
        $("output").textContent = ""
        try {
          const value = select.value
          await request("/local/ai-languages", "PATCH", { action, language: value })
          if (target !== current) return
          preferences[action] = value
          resetAI(button)
        } catch (e) {
          if (target !== current) return
          select.value = preferences[action]
          $("output").textContent = e.message
        } finally {
          if (target === current) disableAI(false)
        }
      }
    }
    disableAI(false)
  } catch (e) {
    if (target === current) $("output").textContent = e.message
  }
}
for (const button of aiButtons) {
  button.onclick = async () => {
    $("output").textContent = ""
    if (button.getAttribute("aria-pressed") === "true") return resetAI(button)
    const action = button.dataset.ai
    if (action === "translation") {
      cancelTranslation()
      translationState = {
        id: current.item.entries.id,
        completed: new Set(),
        inFlight: new Set(),
        total: 0,
        translatedCount: 0,
        done: false,
      }
      await requestTranslationChunk(0, false)
      return
    }
    aiRequest = new AbortController()
    const signal = aiRequest.signal
    disableAI(true)
    $("output").textContent = "正在生成…"
    try {
      const result = await request(
        "/local/ai",
        "POST",
        {
          id: current.item.entries.id,
          action,
          language: $("#" + action).value || "zh-CN",
          provider: $("#provider")?.value || undefined,
        },
        signal,
      )
      if (signal.aborted) return
      $("output").textContent = ""
      $("#abstract").textContent = result.text
      button.setAttribute("aria-pressed", "true")
    } catch (e) {
      if (!signal.aborted) $("output").textContent = e.message
    } finally {
      if (!signal.aborted) disableAI(false)
    }
  }
}
$("#back").onclick = () => history.back()
dialog.oncancel = (e) => {
  e.preventDefault()
  history.back()
}
window.onpopstate = () => {
  if (!dialog.open) return
  aiRequest?.abort()
  cancelTranslation()
  dialog.close()
  const { button, item } = current
  if ((filter === "unread" && item.read) || (filter === "saved" && !item.collections))
    button.remove()
  else button.replaceWith(render(item))
  if (!list.children.length) load().catch(showError)
}
if (location.hash === "#article") history.replaceState(null, "", location.pathname)
for (const button of document.querySelectorAll("[data-filter]")) {
  button.onclick = () => {
    filter = button.dataset.filter
    for (const b of document.querySelectorAll("[data-filter]"))
      b.setAttribute("aria-pressed", String(b === button))
    load().catch(showError)
  }
}
source.onchange = () => load().catch(showError)
$("#more").onclick = () => load(true).catch(showError)
$("#refresh").onclick = async () => {
  $("#refresh").disabled = true
  statusBox.textContent = "正在刷新订阅…"
  try {
    const result = await request("/local/refresh", "POST", {})
    await init()
    if (result.failed.length) statusBox.textContent = result.failed.length + " 个订阅源更新失败"
  } catch (e) {
    showError(e)
  } finally {
    $("#refresh").disabled = false
  }
}
init().catch(showError)
