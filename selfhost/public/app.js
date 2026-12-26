const $ = (selector) => document.querySelector(selector)
const statusBox = $("output")
async function api(path, method = "GET", body) {
  const options = {
    method,
    credentials: "same-origin",
    // Old WebViews otherwise send a null Origin on writes. Never forward a page path.
    mode: "same-origin",
    referrerPolicy: "same-origin",
    referrer: `${window.location.origin}/`,
    headers: { "Content-Type": typeof body === "string" ? "application/xml" : "application/json" },
  }
  if (body !== undefined) {
    options.body = typeof body === "string" ? body : JSON.stringify(body)
  }
  const response = await fetch(path, options)
  const result = await response.json()
  if (response.status === 401 && !$("#login")) window.location.replace("/login")
  if (!response.ok)
    throw new Error(
      {
        401: "密码不正确，请重试。",
        409: "已订阅这个地址。",
        429: "尝试次数过多，请稍后再试。",
        422: "请确认链接指向 RSS 或 Atom 文件。",
        502: "暂时无法读取该订阅源，请检查地址或稍后重试。",
      }[response.status] || result.message,
    )
  return result.data
}
async function task(action) {
  statusBox.textContent = "处理中…"
  const buttons = [...document.querySelectorAll("button")]
  buttons.forEach((b) => (b.disabled = true))
  try {
    statusBox.textContent = (await action()) || ""
  } catch (e) {
    statusBox.textContent = (e && e.message) || "操作失败，请重试。"
  } finally {
    buttons.forEach((b) => (b.disabled = false))
  }
}
function submit(selector, action) {
  $(selector).onsubmit = (e) => {
    e.preventDefault()
    void task(action)
  }
}
function element(tag, value) {
  const el = document.createElement(tag)
  el.textContent = value
  return el
}
function setChildren(parent, nodes) {
  while (parent.firstChild) parent.removeChild(parent.firstChild)
  if (nodes) {
    for (const node of nodes) parent.appendChild(node)
  }
}
const fileReadError = "读取 OPML 文件失败，请重试。"
async function readFileText(file) {
  try {
    if (typeof file.text === "function") {
      const text = await file.text()
      return typeof text === "string" ? text : ""
    }
    return await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "")
      reader.onerror = () => reject(reader.error)
      reader.onabort = () => reject(reader.error)
      reader.readAsText(file, "utf-8")
    })
  } catch (cause) {
    throw new Error(fileReadError, { cause })
  }
}
if ($("#login")) {
  submit("#login", async () => {
    await api("/better-auth/sign-in/email", "POST", { password: $("#password").value })
    window.location.replace("/")
  })
} else {
  let editing
  const dialog = $("dialog")
  function edit(f) {
    editing = f
    $("#name").value = f.title
    $("#group").value = f.category
    dialog.showModal()
  }
  async function render() {
    const { feeds, counts, configured, model, provider, providers } = await api("/local/state")
    const active = Array.isArray(providers)
      ? providers.find((item) => item.id === provider)
      : undefined
    const label = (active && active.label) || "AI"
    $("#ai").textContent = `${label} · ${configured ? model : "未配置密钥"}`
    $("#count").textContent = `我的订阅  ·  ${feeds.length}`
    setChildren(
      $("#groups"),
      [...new Set(feeds.map((f) => f.category).filter(Boolean))].map((g) => element("option", g)),
    )
    setChildren($("#feeds"))
    if (!feeds.length) {
      const placeholder = element("div", "添加第一个订阅，或从其他阅读器导入 OPML 文件。")
      placeholder.className = "row"
      $("#feeds").append(placeholder)
    }
    for (const f of feeds) {
      const row = document.createElement("div")
      row.className = "row"
      const icon = new Image(36, 36)
      icon.src = `/local/icon/${f.id}`
      icon.alt = ""
      const info = document.createElement("div")
      info.append(
        element("strong", f.title),
        element("small", f.error ? `更新失败 · ${f.error}` : f.url),
      )
      const button = element("button", "编辑")
      button.onclick = () => edit(f)
      row.append(
        icon,
        info,
        element("span", f.category || "未分类"),
        element("em", `${counts[f.id]} 未读`),
        button,
      )
      $("#feeds").append(row)
    }
  }
  submit("#add", async () => {
    await api("/subscriptions", "POST", { url: $("#url").value, category: $("#category").value })
    $("#url").value = ""
    await render()
    return "已添加订阅。"
  })
  submit("#edit", async () => {
    dialog.close()
    await api("/subscriptions", "PATCH", {
      feedId: String(editing.id),
      title: $("#name").value,
      category: $("#group").value,
    })
    await render()
    return "订阅已更新。"
  })
  $("#remove").onclick = () => {
    if (!confirm(`取消订阅「${editing.title}」并删除该源文章和收藏？`)) return
    dialog.close()
    void task(async () => {
      await api("/subscriptions", "DELETE", { feedId: String(editing.id) })
      await render()
      return "已取消订阅。"
    })
  }
  $("#cancel").onclick = () => dialog.close()
  $("#refresh").onclick = () =>
    task(async () => {
      const r = await api("/local/refresh", "POST", {})
      await render()
      return `已刷新 ${r.total - r.failed.length} 个订阅源，失败 ${r.failed.length} 个。`
    })
  $("#import").onclick = () => $("#file").click()
  $("#file").onchange = () =>
    task(async () => {
      const file = $("#file").files[0]
      if (!file) return
      $("#file").value = ""
      if (file.size > 2097152) throw new Error("OPML 文件不能超过 2 MiB。")
      const opml = await readFileText(file)
      const r = await api("/subscriptions/import", "POST", opml)
      await render()
      return `导入 ${r.successfulItems.length} 个，跳过重复 ${r.conflictItems.length} 个，失败 ${
        r.parsedErrorItems.length
      } 个。${r.parsedErrorItems.map((i) => `\n${i.url}`).join("")}`
    })
  $("#logout").onclick = () =>
    task(async () => {
      await api("/better-auth/sign-out", "POST", {})
      window.location.replace("/login")
    })
  void task(render)
}
