import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"

import { chromium, expect } from "@playwright/test"
import { join } from "pathe"

import { exportOpml, parseOpml } from "../feeds.ts"
import { createApp } from "../server.ts"
import { Store } from "../store.ts"

// By default these are reproducible, offline fixtures. Local captures may be supplied for UI review.
const captures = process.env.RSS_SAMPLES
const sources = [
  ["https://sspai.com/feed", "blog", "科技资讯", "少数派"],
  ["https://www.ifanr.com/feed", "cn", "科技资讯", "爱范儿"],
  ["https://github.blog/feed/", "atom", "开发与设计", "The GitHub Blog"],
  ["https://feeds.arstechnica.com/arstechnica/index", "rss", "开发与设计", "Ars Technica"],
]
const dir = mkdtempSync(join(tmpdir(), "folo-browser-"))
const screens = process.env.SCREEN_DIR || join(import.meta.dirname, "../screens")
mkdirSync(screens, { recursive: true })
const store = new Store(join(dir, "reader.sqlite"), async (url) => {
  const source = sources.find((row) => row[0] === url)
  if (!source)
    return {
      url,
      type: "image/png",
      bytes: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    }
  const [, name, , title] = source
  const xml = `<rss version="2.0"><channel><title>${title}</title><link>${
    url
  }</link><item><guid>first</guid><title>${
    title
  } · A test article</title><description><![CDATA[<p>清晨的第一班渡轮离开了码头，海面还很平静。</p><p>我们沿着<a href="https://example.org/map">海岸线</a>往北走，看见一座白色灯塔。</p><pre><code>const distance = 12</code></pre>]]></description></item></channel></rss>`
  return {
    url,
    type: "text/xml",
    bytes: captures ? readFileSync(join(captures, name)) : Buffer.from(xml),
  }
})
let calls = 0
const password = "browser-test-password"
const server = createApp(store, {
  password,
  key: "test-only",
  send: async (url, options) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions")
    const req = JSON.parse(options.body)
    calls++
    const summary = req.messages[0].content.startsWith("Summarize")
    const examples = [
      "A morning by the sea",
      "The first ferry left the pier at dawn. The sea was still calm.",
      "We walked north along the coast and saw a white lighthouse.",
    ]
    const content = summary
      ? "这是用于验证摘要展示和缓存的测试响应。"
      : JSON.stringify(
          Object.fromEntries(
            Object.keys(JSON.parse(req.messages[1].content)).map((id, i) => [
              id,
              examples[i] || "Translated paragraph",
            ]),
          ),
        )
    return Response.json({ choices: [{ message: { content } }] })
  },
})
server.listen(0, "127.0.0.1")
await once(server, "listening")
const origin = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  locale: "zh-CN",
  timezoneId: "Asia/Shanghai",
  colorScheme: "light",
})
const page = await context.newPage()
page.setDefaultTimeout(15000)
const errors = []
const unexpected = []
const external = new Set()
const shot = async (name) => {
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: join(screens, `${name}.png`), animations: "disabled" })
}
page.on("pageerror", (e) => {
  errors.push(e.message)
  console.log("Error", e.message)
})
page.on("request", (r) => {
  if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== origin)
    external.add(new URL(r.url()).origin)
})
page.on("response", (r) => {
  const path = new URL(r.url()).pathname
  if (r.status() >= 400 && path !== "/sync/state") unexpected.push([r.status(), path])
  if (process.env.VERBOSE && !/^\/(?:assets|vendor|locales|media)/.test(path))
    console.log(r.status(), r.request().method(), path)
})
page.on("console", (msg) => {
  if (msg.type() === "error" && /SQL|Content Security Policy/.test(msg.text()))
    errors.push(msg.text().slice(0, 150))
})
try {
  await page.goto(origin)
  await expect(page.locator("#password")).toBeVisible()
  await shot("01-login")
  await page.locator("#password").fill(password)
  await page.getByRole("button", { name: "进入阅读器" }).click()
  await page.getByTestId("local-manage").click()
  await page.locator("#url").fill(sources[0][0])
  await page.locator("#category").fill("科技资讯")
  await page.locator("#add button").click()
  await expect(page.locator("#feeds .row strong")).toHaveCount(1)
  console.log("PASS login + add")
  const opml = exportOpml(sources.map(([url, , category, title]) => ({ url, category, title })))
  await page
    .locator("#file")
    .setInputFiles({ name: "feeds.opml", mimeType: "application/xml", buffer: Buffer.from(opml) })
  await expect(page.locator("#feeds .row")).toHaveCount(4)
  await expect(page.locator("output")).toContainText("跳过重复 1")
  await shot("02-import")
  const downloaded = page.waitForEvent("download")
  await page.getByText("导出 OPML").click()
  const path = await (await downloaded).path()
  assert.equal(parseOpml(readFileSync(path, "utf8")).length, 4)
  await page.locator(".row button").first().click()
  await page.locator("#group").fill("海外科技")
  await page.locator("#edit .primary").click()
  await expect(page.locator(".row span").filter({ hasText: "海外科技" })).toBeVisible()
  const count = store.list({ limit: 100 }).length
  await page.locator("#refresh").click()
  await expect(page.locator("output")).toContainText("已刷新 4")
  assert.equal(store.list({ limit: 100 }).length, count)
  console.log("PASS OPML + edit + refresh", count, "entries")
  await page.locator(".back").click()
  await page.getByTestId("local-summary").waitFor()
  await page.getByText("科技资讯", { exact: true }).first().click()
  await expect(page.locator("[data-entry-id]").first()).toBeVisible()
  await page.getByText("开发与设计", { exact: true }).first().click()
  const target = page
    .locator("[data-entry-id]")
    .filter({ hasText: captures ? "Creative coding" : "The GitHub Blog" })
    .first()
  await target.click()
  await page.getByTestId("local-summary").waitFor()
  await expect.poll(() => store.list({ read: true }).length).toBeGreaterThan(0)
  await page.getByTestId("command-action-entry-star").first().click()
  await expect.poll(() => store.list({ isCollection: true }).length).toBe(1)
  await shot("03-reader")
  console.log("PASS read + star")
  await page.getByTestId("local-summary-language").selectOption("zh-CN")
  await page.getByTestId("local-translation-language").selectOption("en")
  await page.getByTestId("local-summary").click()
  await expect(page.getByText(/验证摘要展示/)).toBeVisible()
  await page.getByTestId("local-summary").click()
  await page.getByTestId("local-summary").click()
  await expect(page.getByText(/验证摘要展示/)).toBeVisible()
  assert.equal(calls, 1)
  await shot("04-summary-mock")
  await page.getByTestId("local-translation").click()
  await expect(page.getByText("A morning by the sea")).toBeVisible()
  const paired = page.locator('article span[lang="en"][dir="auto"]')
  if (!captures) {
    await expect(paired).toHaveCount(2)
    await expect(paired.first()).toHaveCSS("display", "block")
    await expect(paired.first().locator("..")).toContainText("清晨的第一班")
    await expect(paired.nth(1).locator("..")).toContainText("白色灯塔")
    await expect(page.getByText(/验证摘要展示/)).toBeVisible()
  }
  assert.ok(calls >= 2)
  await shot("05-translation-mock")
  await page.getByTestId("local-translation").click()
  await expect(paired).toHaveCount(0)
  await expect(page.getByText(/验证摘要展示/)).toBeVisible()
  console.log("PASS AI mock summary + cache + paired translation")
  await page.reload()
  await page.getByTestId("local-summary").waitFor()
  await page
    .getByText(/^(收藏|已收藏|Starred|收藏夹)$/)
    .first()
    .click()
  await page.locator("[data-entry-id]").first().click()
  await expect(page.getByTestId("local-summary")).toBeVisible()
  await expect.poll(() => store.list({ isCollection: true }).length).toBe(1)
  await shot("06-starred")
  await expect(page.getByTestId("local-translation-language")).toHaveValue("en")
  if (!captures) {
    const mobile = await context.newPage()
    await mobile.setViewportSize({ width: 390, height: 844 })
    await mobile.goto(`${origin}/mobile`)
    await mobile.locator(".item").first().click()
    await expect(mobile.locator("dialog")).toBeVisible()
    await expect(mobile.locator("[data-ai=summary]")).toBeEnabled()
    const settingsToggle = mobile.getByRole("button", { name: "阅读设置" })
    await expect(settingsToggle).toBeVisible()
    await expect(settingsToggle).toHaveAttribute("aria-expanded", "false")
    await expect(settingsToggle).toHaveAttribute("aria-controls", "ai-settings")
    await expect(mobile.locator("#ai-settings")).toBeHidden()
    // Verify opaque article layer, background scroll lock, compact single-row toolbar and 44px touch targets.
    const layout = await mobile.evaluate(() => {
      const dialog = document.querySelector("dialog")
      const header = dialog.querySelector("header")
      const article = dialog.querySelector("article")
      const byline = dialog.querySelector("#byline")
      const actions = dialog.querySelector(".actions")
      const content = dialog.querySelector("#content")
      const main = document.querySelector("main")
      const buttons = [...actions.querySelectorAll("button")].map((b) => {
        const r = b.getBoundingClientRect()
        return { top: r.top, width: r.width, height: r.height }
      })
      return {
        dialogBg: getComputedStyle(dialog).backgroundColor,
        mainVisibility: getComputedStyle(main).visibility,
        mainAriaHidden: main.getAttribute("aria-hidden"),
        htmlLocked:
          document.documentElement.classList.contains("article-open") &&
          getComputedStyle(document.documentElement).overflowY === "hidden",
        bodyLocked:
          document.body.classList.contains("article-open") &&
          getComputedStyle(document.body).overflowY === "hidden",
        headerBottom: header.getBoundingClientRect().bottom,
        articleTop: article.getBoundingClientRect().top,
        bylineTop: byline.getBoundingClientRect().top,
        actionsHeight: actions.getBoundingClientRect().height,
        actionsBottom: actions.getBoundingClientRect().bottom,
        contentTop: content.getBoundingClientRect().top,
        buttons,
        noOverflow:
          document.documentElement.scrollWidth <= window.innerWidth &&
          dialog.scrollWidth <= dialog.clientWidth,
      }
    })
    assert.equal(layout.dialogBg, "rgb(255, 255, 255)")
    assert.equal(layout.mainVisibility, "hidden")
    assert.equal(layout.mainAriaHidden, "true")
    assert.equal(layout.htmlLocked, true)
    assert.equal(layout.bodyLocked, true)
    assert.ok(layout.headerBottom <= layout.articleTop + 1)
    assert.ok(layout.headerBottom <= layout.bylineTop)
    assert.ok(layout.actionsHeight <= 60)
    assert.ok(layout.actionsBottom <= layout.contentTop + 1)
    assert.equal(layout.buttons.length, 3)
    for (const btn of layout.buttons) {
      assert.ok(btn.height >= 44 && btn.width >= 44)
      assert.ok(Math.abs(btn.top - layout.buttons[0].top) <= 4)
    }
    assert.equal(layout.noOverflow, true)
    await expect(mobile.locator("#summary")).toHaveValue("zh-CN")
    await expect(mobile.locator("#translation")).toHaveValue("en")
    await mobile.locator("[data-ai=translation]").click()
    await expect(mobile.locator("#content p span[lang=en]")).toHaveCount(2)
    await mobile.screenshot({ path: join(screens, "07-mobile.png") })
    await settingsToggle.click()
    await expect(settingsToggle).toHaveAttribute("aria-expanded", "true")
    await expect(mobile.locator("#ai-settings")).toBeVisible()
    await expect(mobile.getByLabel("摘要语言")).toBeVisible()
    await expect(mobile.getByLabel("翻译语言")).toBeVisible()
    await expect(mobile.getByLabel("AI 提供商")).toBeVisible()
    const expandedLayout = await mobile.evaluate(() => {
      const panel = document.querySelector("#ai-settings").getBoundingClientRect()
      const content = document.querySelector("#content").getBoundingClientRect()
      return { panelBottom: panel.bottom, contentTop: content.top }
    })
    assert.ok(expandedLayout.panelBottom <= expandedLayout.contentTop + 1)
    await mobile.locator("#translation").selectOption("ja")
    await expect(mobile.locator("#content span[lang]")).toHaveCount(0)
    await expect(mobile.locator("#translation")).toBeEnabled()
    await expect(mobile.locator("#summary")).toHaveValue("zh-CN")
    // Verify narrow 320px viewport with enlarged text has no horizontal overflow.
    await mobile.setViewportSize({ width: 320, height: 640 })
    await mobile.evaluate(() => {
      document.documentElement.style.fontSize = "150%"
    })
    const narrowOverflow = await mobile.evaluate(() => {
      const dialog = document.querySelector("dialog")
      return (
        document.documentElement.scrollWidth > window.innerWidth ||
        dialog.scrollWidth > dialog.clientWidth
      )
    })
    assert.equal(narrowOverflow, false)
    await mobile.evaluate(() => {
      document.documentElement.style.fontSize = ""
    })
    await mobile.setViewportSize({ width: 390, height: 844 })
    // Verify favorite toggle and Back navigation restore the list cleanly.
    const saveBtn = mobile.locator("#save")
    if ((await saveBtn.getAttribute("aria-pressed")) === "true") {
      await saveBtn.click()
      await expect(saveBtn).toHaveAttribute("aria-pressed", "false")
    }
    await saveBtn.click()
    await expect(saveBtn).toHaveAttribute("aria-pressed", "true")
    await expect(saveBtn).toContainText("已收藏")
    await mobile.locator("#back").click()
    await expect(mobile.locator("dialog")).toBeHidden()
    await expect(mobile.locator("body")).not.toHaveClass(/article-open/)
    await expect(mobile.locator("main")).toBeVisible()
    await expect(mobile.locator(".item").first()).toContainText("已收藏")
    // Verify opening another article collapses settings while keeping saved language choices.
    await mobile.locator(".item").nth(1).click()
    await expect(mobile.locator("dialog")).toBeVisible()
    await expect(mobile.locator("[data-ai=summary]")).toBeEnabled()
    await expect(settingsToggle).toHaveAttribute("aria-expanded", "false")
    await expect(mobile.locator("#ai-settings")).toBeHidden()
    await expect(mobile.locator("#summary")).toHaveValue("zh-CN")
    await expect(mobile.locator("#translation")).toHaveValue("ja")
    await mobile.locator("#back").click()
    await expect(mobile.locator("dialog")).toBeHidden()
    await mobile.close()
    console.log("PASS mobile reader + settings toggle + favorite + back")
  }
  await page.getByTestId("local-manage").click()
  await page.locator("#logout").click()
  await page.locator("#password").waitFor()
  assert.equal((await context.request.get(`${origin}/subscriptions`)).status(), 401)
  await page.goto(origin)
  await expect(page.locator("#password")).toBeVisible()
  console.log("PASS reload + starred + logout")
  assert.deepEqual(errors, [])
  assert.deepEqual(unexpected, [])
  assert.equal(external.size, 0)
  console.log("PASS no page errors, unexpected HTTP errors or external browser requests")
} catch (e) {
  await shot("failure")
  console.log(
    (await page.locator("body").textContent()).slice(0, 450),
    errors,
    unexpected,
    external,
  )
  throw e
} finally {
  await browser.close()
  server.closeAllConnections()
  server.close()
  store.db.close()
  rmSync(dir, { recursive: true, force: true })
}
