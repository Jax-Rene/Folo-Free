const $ = (selector) => document.querySelector(selector)
const dialog = $("dialog")
const main = $("main")
const list = $("#list")
const source = $("#source")
const statusBox = $("#status")
const output = $("output")
const aiButtons = document.querySelectorAll("[data-ai]")
const settingsToggle = $("#ai-settings-toggle")
const settingsPanel = $("#ai-settings")
const pageSize = 30
let filter = "all"
let cursor
let generation = 0
let openToken = 0
let current
const listRows = new Map()
const activeMutations = new Map()
let aiRequest
let translationAbort
const translationChunkSize = 6
function setChildren(parent, nodes) {
  while (parent.firstChild) parent.removeChild(parent.firstChild)
  if (nodes) {
    for (const node of nodes) parent.appendChild(node)
  }
}
function createAbortHandle() {
  if (typeof AbortController === "function") {
    const controller = new AbortController()
    return {
      signal: controller.signal,
      isAborted: () => controller.signal.aborted,
      abort: () => controller.abort(),
    }
  }
  let aborted = false
  return {
    signal: undefined,
    isAborted: () => aborted,
    abort: () => {
      aborted = true
    },
  }
}
function selectedProvider() {
  const providerSelect = $("#provider")
  return (providerSelect && providerSelect.value) || undefined
}
async function request(path, method = "GET", body, signal) {
  const options = {
    method,
    credentials: "same-origin",
    // Old WebViews otherwise send a null Origin on writes. Never forward a page path.
    mode: "same-origin",
    referrerPolicy: "same-origin",
    referrer: `${window.location.origin}/`,
    headers: { "Content-Type": "application/json" },
  }
  if (body !== undefined) options.body = JSON.stringify(body)
  if (signal) options.signal = signal
  const res = await fetch(path, options)
  if (res.status === 401) {
    window.location.replace("/login")
    throw new Error("登录已过期，请重新登录。")
  }
  if (!res.ok) {
    if (res.status === 503) {
      throw new Error("未配置 AI 密钥，请先在服务端设置。")
    }
    const error = await res.json().catch(() => null)
    let detail = error && typeof error.message === "string" ? error.message.trim() : ""
    if (detail.length > 100) detail = `${detail.slice(0, 100)}…`
    throw new Error(detail ? `请求失败：${detail}` : "请求失败，请重试。")
  }
  const json = await res.json()
  return json.data !== undefined && json.data !== null ? json.data : json
}
function errorText(e) {
  if (e && e.name === "TypeError") return "网络连接失败，请稍后重试。"
  return (e && e.message) || "请求失败，请重试。"
}
function showError(e) {
  statusBox.textContent = errorText(e)
}
function setOutput(text, isError = false) {
  output.textContent = text
  output.classList.toggle("error", Boolean(text && isError))
}
function setSettingsOpen(open) {
  settingsPanel.hidden = !open
  settingsToggle.setAttribute("aria-expanded", String(open))
}
settingsToggle.onclick = () => setSettingsOpen(settingsPanel.hidden)
function formatDate(publishedAt) {
  return new Date(publishedAt).toLocaleDateString("zh-CN", { month: "short", day: "numeric" })
}
function meta(row) {
  return [row.collections && "★ 已收藏", row.feeds.title, formatDate(row.entries.publishedAt)]
    .filter(Boolean)
    .join(" · ")
}
function element(tag, text, cls) {
  const el = document.createElement(tag)
  el.textContent = text
  if (cls) el.className = cls
  return el
}
function renderByline(item) {
  const byline = $("#byline")
  const title = item.feeds.title
  const date = formatDate(item.entries.publishedAt)
  setChildren(byline)
  if (title) {
    byline.appendChild(document.createTextNode(`${title} `))
    byline.appendChild(element("span", `· ${date}`, "byline-date"))
  } else {
    byline.appendChild(element("span", date, "byline-date"))
  }
}
function nextMutation(id, field) {
  const key = `${field}:${id}`
  const token = Symbol(field)
  activeMutations.set(key, token)
  const isLatest = () => activeMutations.get(key) === token
  return {
    isLatest,
    finish: () => {
      if (isLatest()) activeMutations.delete(key)
    },
  }
}
function shouldHideRow(row) {
  return (filter === "unread" && row.read) || (filter === "saved" && !row.collections)
}
function syncButton(button, row) {
  button.classList.toggle("seen", Boolean(row.read))
  const metaEl = button.querySelector(".meta")
  if (metaEl) metaEl.textContent = meta(row)
}
function syncListEntry(id, patch, { focus = false } = {}) {
  const entry = listRows.get(id)
  if (!entry || !entry.button.isConnected) return
  if ("read" in patch) entry.row.read = patch.read
  if ("collections" in patch) entry.row.collections = patch.collections
  const active = Boolean(current && current.item.entries.id === id)
  if (!active && !entry.button.disabled && shouldHideRow(entry.row)) {
    entry.button.remove()
    listRows.delete(id)
    if (!list.children.length && !dialog.open) load().catch(showError)
    return
  }
  syncButton(entry.button, entry.row)
  if (focus) entry.button.focus({ preventScroll: true })
}
function applyMutationResult(target, token, patch) {
  const id = target.item.entries.id
  if (isActiveArticle(target, token)) {
    controls()
    return
  }
  if (current && current.item.entries.id === id) {
    if ("read" in patch) current.item.read = patch.read
    if ("collections" in patch) current.item.collections = patch.collections
    if (dialog.open) controls()
  }
  syncListEntry(id, patch)
}
function render(row) {
  const button = element("button", "", "item")
  button.classList.toggle("seen", Boolean(row.read))
  button.append(
    element("span", meta(row), "meta"),
    element("strong", row.entries.title),
    element("span", row.entries.description, "preview"),
  )
  listRows.set(row.entries.id, { button, row })
  button.onclick = async () => {
    const token = ++openToken
    let target
    button.disabled = true
    try {
      const item = await request(`/entries?id=${encodeURIComponent(row.entries.id)}`)
      if (token !== openToken || !button.isConnected) return
      button.disabled = false
      target = { item, button }
      current = target
      renderByline(item)
      $("h1").textContent = item.entries.title
      // Only the server-sanitized feed body is HTML. Other fields use textContent.
      $("#content").innerHTML = item.entries.content
      $("#original").href = item.entries.url
      setOutput("")
      $("#abstract").textContent = ""
      $("#translated-title").textContent = ""
      setSettingsOpen(false)
      for (const button of aiButtons) button.setAttribute("aria-pressed", "false")
      $("#read").disabled = false
      $("#save").disabled = false
      loadLanguages()
      controls()
      openArticle()
      if (!item.read) await mark(target, true, token)
    } catch (e) {
      if (token !== openToken) return
      if (target) {
        if (isActiveArticle(target, token) && dialog.open) setOutput(errorText(e), true)
      } else if (button.isConnected) {
        showError(e)
      }
    } finally {
      if (!target) {
        button.disabled = false
        // Re-check row visibility if an in-flight read/save settled while reopen was pending.
        const existing = listRows.get(row.entries.id)
        if (button.isConnected && existing && existing.button === button) {
          syncListEntry(row.entries.id, {})
        }
      }
    }
  }
  return button
}
async function load(append = false) {
  const version = ++generation
  if (!append) {
    cursor = undefined
    listRows.clear()
    setChildren(list)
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
  // Keep pagination compatible with WebViews that predate Array.at.
  const lastIndex = rows.length - 1
  const last = lastIndex >= 0 ? rows[lastIndex] : undefined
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
function isActiveArticle(target, token) {
  return Boolean(target) && current === target && token === openToken
}
async function mark(target, read, token = openToken) {
  const id = target.item.entries.id
  const mutation = nextMutation(id, "read")
  if (isActiveArticle(target, token)) $("#read").disabled = true
  try {
    await request("/reads", read ? "POST" : "DELETE", read ? { entryIds: [id] } : { id })
    if (!mutation.isLatest()) return
    target.item.read = read
    applyMutationResult(target, token, { read })
  } finally {
    mutation.finish()
    if (isActiveArticle(target, token)) $("#read").disabled = false
  }
}
$("#read").onclick = () => {
  const target = current
  if (!target) return
  const token = openToken
  mark(target, !target.item.read, token).catch((e) => {
    if (isActiveArticle(target, token) && dialog.open) setOutput(errorText(e), true)
  })
}
$("#save").onclick = async () => {
  const target = current
  if (!target) return
  const token = openToken
  const item = target.item
  const id = item.entries.id
  const save = !item.collections
  const mutation = nextMutation(id, "save")
  $("#save").disabled = true
  try {
    await request("/collections", save ? "POST" : "DELETE", { id })
    if (!mutation.isLatest()) return
    const collections = save ? { createdAt: new Date().toISOString() } : undefined
    item.collections = collections
    applyMutationResult(target, token, { collections })
  } catch (e) {
    if (isActiveArticle(target, token) && dialog.open) setOutput(errorText(e), true)
  } finally {
    mutation.finish()
    if (isActiveArticle(target, token)) $("#save").disabled = false
  }
}
function disableAI(disabled) {
  for (const control of document.querySelectorAll("[data-ai], #ai-settings select"))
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
  if (translationAbort) translationAbort.abort()
  translationAbort = undefined
}
// The server returns cumulative HTML. Anchor the visible original block when earlier text grows.
function renderTranslation(result) {
  const content = $("#content")
  const selector = "p,h1,h2,h3,h4,h5,h6,li,dt,dd,pre,tr,figcaption,img"
  const top = $("dialog header").getBoundingClientRect().bottom
  let index = -1
  let before
  if (content.getBoundingClientRect().top < top) {
    const blocks = content.querySelectorAll(selector)
    for (let i = 0; i < blocks.length; i++) {
      const rect = blocks[i].getBoundingClientRect()
      if (rect.bottom > top) {
        index = i
        before = rect.top
        break
      }
    }
  }
  setOutput(result.done ? "" : `正在翻译… (${result.translatedCount}/${result.total})`)
  $("#translated-title").textContent = result.title
  // Server combines sanitized article markup with escaped plain-text translations.
  content.innerHTML = result.html
  if (index >= 0) {
    const anchor = content.querySelectorAll(selector)[index]
    if (anchor) dialog.scrollTop += anchor.getBoundingClientRect().top - before
  }
}
async function translateArticle(button) {
  cancelTranslation()
  const handle = createAbortHandle()
  translationAbort = handle
  const target = current
  const token = openToken
  const language = $("#translation").value || "zh-CN"
  const provider = selectedProvider()
  const active = () => !handle.isAborted() && isActiveArticle(target, token) && dialog.open
  let start = 0
  let translated = 0
  let total
  button.setAttribute("aria-pressed", "true")
  setOutput("正在翻译…")
  try {
    while (active()) {
      const result = await request(
        "/local/ai",
        "POST",
        {
          id: target.item.entries.id,
          action: "translation",
          language,
          provider,
          start,
          count: translationChunkSize,
          includeTitle: true,
        },
        handle.signal,
      )
      if (!active()) return
      const { nextStart, translatedCount, done } = result
      if (total === undefined) total = result.total
      if (
        !Number.isSafeInteger(total) ||
        total !== result.total ||
        !Number.isSafeInteger(translatedCount) ||
        translatedCount <= translated ||
        translatedCount > total ||
        done !== (translatedCount === total) ||
        (!done &&
          (!Number.isSafeInteger(nextStart) ||
            nextStart === start ||
            nextStart < 0 ||
            nextStart >= total))
      ) {
        throw new Error("翻译进度异常，请重试。")
      }
      translated = translatedCount
      renderTranslation(result)
      if (done) return
      start = nextStart
    }
  } catch (e) {
    if (active()) {
      button.setAttribute("aria-pressed", "false")
      const resume = translated ? ` 已翻译 ${translated}/${total}，点“对照翻译”继续。` : ""
      setOutput(errorText(e) + resume, true)
    }
  } finally {
    if (translationAbort === handle) translationAbort = undefined
  }
}
async function loadLanguages() {
  const target = current
  disableAI(true)
  try {
    const { languages, preferences, provider, providers } = await request("/local/ai-languages")
    if (current !== target) return
    let activeProvider = provider || ""
    const providerSelect = $("#provider")
    if (providerSelect && Array.isArray(providers)) {
      setChildren(providerSelect)
      for (const item of providers) {
        providerSelect.add(
          new Option(item.configured ? item.label : `${item.label}（未配置）`, item.id),
        )
      }
      providerSelect.value = activeProvider
      providerSelect.onchange = async () => {
        if (translationAbort) resetAI($("[data-ai=translation]"))
        disableAI(true)
        setOutput("")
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
          setOutput(errorText(e), true)
        } finally {
          if (target === current) disableAI(false)
        }
      }
    }
    for (const button of aiButtons) {
      const action = button.dataset.ai
      const select = $(`#${action}`)
      setChildren(select, [new Option("默认简中", "")])
      for (const [code, label] of Object.entries(languages)) select.add(new Option(label, code))
      select.value = preferences[action]
      select.onchange = async () => {
        if (action === "translation" && translationAbort) resetAI(button)
        disableAI(true)
        setOutput("")
        try {
          const value = select.value
          await request("/local/ai-languages", "PATCH", { action, language: value })
          if (target !== current) return
          preferences[action] = value
          resetAI(button)
        } catch (e) {
          if (target !== current) return
          select.value = preferences[action]
          setOutput(errorText(e), true)
        } finally {
          if (target === current) disableAI(false)
        }
      }
    }
    disableAI(false)
  } catch (e) {
    if (target === current) setOutput(errorText(e), true)
  }
}
for (const button of aiButtons) {
  button.onclick = async () => {
    if (!current) return
    setOutput("")
    if (button.getAttribute("aria-pressed") === "true") return resetAI(button)
    const action = button.dataset.ai
    if (action === "translation") return translateArticle(button)
    const target = current
    const token = openToken
    if (aiRequest) aiRequest.abort()
    aiRequest = createAbortHandle()
    const abortHandle = aiRequest
    disableAI(true)
    setOutput("正在生成…")
    try {
      const result = await request(
        "/local/ai",
        "POST",
        {
          id: target.item.entries.id,
          action,
          language: $(`#${action}`).value || "zh-CN",
          provider: selectedProvider(),
        },
        abortHandle.signal,
      )
      if (abortHandle.isAborted() || !isActiveArticle(target, token)) return
      setOutput("")
      $("#abstract").textContent = result.text
      button.setAttribute("aria-pressed", "true")
    } catch (e) {
      if (!abortHandle.isAborted() && isActiveArticle(target, token)) setOutput(errorText(e), true)
    } finally {
      if (!abortHandle.isAborted() && isActiveArticle(target, token)) disableAI(false)
    }
  }
}
function openArticle() {
  if (!dialog.open) {
    dialog.showModal()
    history.pushState({ article: true }, "", "#article")
  }
  document.documentElement.classList.add("article-open")
  document.body.classList.add("article-open")
  if (main) main.setAttribute("aria-hidden", "true")
  dialog.scrollTop = 0
}
function requestClose() {
  if (!dialog.open) return
  if (history.state && history.state.article) history.back()
  else dialog.close()
}
function finishClose() {
  openToken++
  if (aiRequest) {
    aiRequest.abort()
    aiRequest = undefined
  }
  cancelTranslation()
  setSettingsOpen(false)
  $("#read").disabled = false
  $("#save").disabled = false
  document.documentElement.classList.remove("article-open")
  document.body.classList.remove("article-open")
  if (main) main.removeAttribute("aria-hidden")
  const closed = current
  current = undefined
  if (!closed) return
  const { item } = closed
  syncListEntry(
    item.entries.id,
    { read: item.read, collections: item.collections },
    { focus: true },
  )
}
$("#back").onclick = () => requestClose()
dialog.oncancel = (e) => {
  e.preventDefault()
  requestClose()
}
dialog.addEventListener("close", finishClose)
window.onpopstate = () => {
  if (dialog.open) dialog.close()
}
if (window.location.hash === "#article") history.replaceState(null, "", window.location.pathname)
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
    if (result.failed.length) statusBox.textContent = `${result.failed.length} 个订阅源更新失败`
  } catch (e) {
    showError(e)
  } finally {
    $("#refresh").disabled = false
  }
}
init().catch(showError)
