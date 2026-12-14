import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { randomUUID, X509Certificate } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setDefaultCACertificates } from "node:tls"

import { createApp } from "../server.ts"
import { Store } from "../store.ts"

const dir = mkdtempSync(join(tmpdir(), "desktop-"))
const scope = randomUUID()
const password = randomUUID()
const store = new Store(":memory:", async (url) => ({
  url,
  type: "text/xml",
  bytes: Buffer.from(
    "<rss version='2.0'><channel><title>Fixture</title><link>https://example.org</link><item><guid>one</guid><title>Isolated article</title><description>Rendered fixture paragraph</description><link>https://example.org/article</link></item></channel></rss>",
  ),
}))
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
  setDefaultCACertificates([cert.toString()])
  server = createServer({ cert, key: readFileSync(key) })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const origin = `https://127.0.0.1:${server.address().port}`
  const app = createApp(store, { password, email: `${randomUUID()}@example.org`, origin })
  await store.subscribe({ url: "https://example.org/feed.xml", title: "Fixture", category: "" })
  store.db.prepare("UPDATE articles SET description = ?").run("Preview only")
  let redirected = false,
    attempts = 0,
    desktop = ""
  server.on("request", (req, res) => {
    if (req.url === "/trap") {
      redirected = true
      res.writeHead(400).end()
      return
    }
    if (req.url === "/better-auth/sign-in/email" && ++attempts === 2) {
      req.resume()
      res.writeHead(307, { Location: "/trap" }).end()
      return
    }
    if (req.url === "/better-auth/sign-out") desktop = req.headers.cookie
    app.emit("request", req, res)
  })
  const web = (path, cookie, body) =>
    fetch(origin + path, {
      headers: { origin, cookie, "content-type": "application/json" },
      method: body ? "POST" : "GET",
      body: JSON.stringify(body),
    })
  const login = await web("/better-auth/sign-in/email", "", { password })
  assert.equal(login.status, 200)
  const cookie = login.headers.get("set-cookie").split(";")[0]
  const phase = async (name) => {
    const child = spawn(process.argv[2], ["--fixture"], {
      stdio: ["pipe", "inherit", "inherit"],
      timeout: 45000,
    })
    await new Promise((resolve, reject) => {
      child.on("error", reject)
      child.on("exit", (code) =>
        code === 0 ? resolve() : reject(new Error(`${name} failed, code ${code}`)),
      )
      child.stdin.end(
        JSON.stringify({
          phase: name,
          scope,
          origin,
          cert: new X509Certificate(cert).raw.toString("base64"),
          password: name === "login" ? password : undefined,
        }),
      )
    })
    console.log(name, "passed")
  }
  await phase("login")
  assert.equal(redirected, false)
  assert.equal(attempts, 4)
  const read = async () => (await (await web("/entries", cookie, {})).json()).data[0].read
  assert.equal(await read(), false)
  await phase("resume")
  assert.ok(desktop && desktop !== cookie)
  assert.equal((await web("/better-auth/get-session", desktop)).status, 401)
  assert.equal((await web("/better-auth/get-session", cookie)).status, 200)
  assert.equal(await read(), true)
  await phase("signed-out")
  console.log("HTTPS, redirect refusal, session isolation and read sync passed")
} finally {
  server?.close()
  store.db.close()
  rmSync(dir, { recursive: true, force: true })
}
