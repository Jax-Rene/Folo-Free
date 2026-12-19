import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { randomUUID, X509Certificate } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createApp } from "../../../selfhost/server.ts"
import { Store } from "../../../selfhost/store.ts"

const png1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
)

const dir = mkdtempSync(join(tmpdir(), "desktop-full-"))
const scope = randomUUID()
const password = randomUUID()
const rss = `<rss version="2.0"><channel><title>Native Test</title><link>https://example.org</link>
<item><guid>a1</guid><title>First Article</title><link>https://example.org/1</link><pubDate>Sat, 19 Dec 2026 10:00:00 GMT</pubDate><description><![CDATA[<h2>Subhead</h2><p>Hello native reader.</p><figure><img src="https://example.org/cover.png" alt="Cover"/><figcaption>A cover</figcaption></figure>]]></description></item>
<item><guid>a2</guid><title>Second Article</title><link>https://example.org/2</link><pubDate>Sat, 19 Dec 2026 09:00:00 GMT</pubDate><description><![CDATA[<p>Second body paragraph.</p>]]></description></item>
</channel></rss>`

const store = new Store(":memory:", async (url) => {
  if (url.endsWith(".png")) {
    return { url, type: "image/png", bytes: png1x1 }
  }
  return { url, type: "text/xml", bytes: Buffer.from(rss) }
})

const mockSend = async (url, init) => {
  const body = JSON.parse(String(init?.body ?? "{}"))
  const isGemini = String(url).includes("generativelanguage.googleapis.com")
  const userText = isGemini
    ? body.contents?.[0]?.parts?.[0]?.text ?? ""
    : body.messages?.[1]?.content ?? ""
  const systemText = isGemini
    ? body.systemInstruction?.parts?.[0]?.text ?? ""
    : body.messages?.[0]?.content ?? ""

  let content
  if (systemText.includes("Translate each value")) {
    const input = JSON.parse(userText)
    const out = {}
    for (const [k, v] of Object.entries(input)) {
      out[k] = `[译] ${v}`
    }
    content = JSON.stringify(out)
  } else {
    content = "- Point one\n- Point two"
  }

  if (isGemini) {
    return new Response(
      JSON.stringify({
        candidates: [{ finishReason: "STOP", content: { parts: [{ text: content }] } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }
  return new Response(
    JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }] }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  )
}

let server
try {
  const key = join(dir, "key.pem")
  const crt = join(dir, "cert.pem")
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      crt,
    ],
    { stdio: "ignore" },
  )
  const cert = readFileSync(crt)
  server = createServer({ cert, key: readFileSync(key) })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const origin = `https://127.0.0.1:${server.address().port}`
  const app = createApp(store, {
    password,
    email: `${randomUUID()}@example.org`,
    origin,
    key: "sk-test-deepseek",
    geminiKey: "gm-test-gemini",
    send: mockSend,
  })
  server.on("request", (req, res) => app.emit("request", req, res))
  await store.subscribe({ url: "https://example.org/feed.xml", title: "Native Test", category: "" })

  const child = spawn(process.argv[2], [], {
    stdio: ["pipe", "inherit", "inherit"],
    timeout: 45000,
  })
  await new Promise((resolve, reject) => {
    child.on("error", reject)
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`FullFixture exited with ${code}`)),
    )
    child.stdin.end(
      JSON.stringify({
        scope,
        origin,
        cert: new X509Certificate(cert).raw.toString("base64"),
        password,
      }),
    )
  })
  assert.ok(true)
} finally {
  server?.close()
  store.db.close()
  rmSync(dir, { recursive: true, force: true })
}
