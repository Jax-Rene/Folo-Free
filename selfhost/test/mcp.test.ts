import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"

import { createBridge } from "../mcp.ts"

test("read-only OAuth bridge isolates grants, pins redirects and pages by insertion ID", async (t) => {
  const db = new DatabaseSync(":memory:")
  const state = new DatabaseSync(":memory:")
  db.exec(`CREATE TABLE feeds(id INTEGER, title TEXT);
    CREATE TABLE articles(id INTEGER,feed INTEGER,title TEXT,url TEXT,published TEXT,inserted TEXT,description TEXT,content TEXT,seen INTEGER);
    INSERT INTO feeds VALUES(1,'Test');
    INSERT INTO articles VALUES(1,1,'First','https://example.org/1','2026','2026-11-01T00:00:00.000Z','short','<p>Hello</p>',0),
    (2,1,'Second','https://example.org/2','2025','2026-11-01T00:00:00.000Z','short','<p>World</p>',1);`)
  const origin = "https://reader.example.org"
  const cookie = "ff_session=" + randomBytes(32).toString("hex")
  const server = createServer()
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
    state.close()
    db.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === "object")
  const base = "http://127.0.0.1:" + address.port
  const bridge = createBridge(db, state, base, (c) => Promise.resolve(c === cookie))
  server.on("request", (req, res) => bridge.emit("request", req, res))
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, {
      method: "POST",
      redirect: "manual",
      headers,
      body: body instanceof URLSearchParams ? body : JSON.stringify(body),
    })
  const call = (name: string, args: unknown, bearer = "") =>
    post(
      "/mcp",
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      { authorization: "Bearer " + bearer },
    )
  const unauthed = await call("folo_list", {})
  assert.equal(unauthed.status, 401)
  assert.match(unauthed.headers.get("www-authenticate")!, /oauth-protected-resource/)
  const list = await (await post("/mcp", { jsonrpc: "2.0", id: 2, method: "tools/list" })).json()
  assert.equal(list.result.tools.length, 2)
  assert.ok(
    list.result.tools.every(
      (x: { annotations: { readOnlyHint: boolean } }) => x.annotations.readOnlyHint,
    ),
  )
  const callback = "https://chatgpt.com/connector_platform_oauth_redirect"
  assert.equal((await post("/oauth/register", { redirect_uris: [callback + ".evil"] })).status, 400)
  const reg = await (await post("/oauth/register", { redirect_uris: [callback] })).json()
  const verifier = randomBytes(32).toString("base64url")
  const params = {
    client_id: reg.client_id,
    redirect_uri: callback,
    code_challenge_method: "S256",
    response_type: "code",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    state: "<test>",
    scope: "articles:read",
    resource: base + "/mcp",
  }
  const form = new URLSearchParams({ ...params, allow: "yes" })
  assert.equal((await post("/oauth/authorize", form, { origin: base })).status, 401)
  assert.equal((await post("/oauth/authorize", form, { origin, cookie })).status, 403)
  assert.equal(
    (
      await post("/oauth/authorize", new URLSearchParams({ ...params, redirect_uri: origin }), {
        origin: base,
        cookie,
      })
    ).status,
    400,
  )
  const consent = await fetch(base + "/oauth/authorize?" + form)
  assert.ok((await consent.text()).includes("&lt;test&gt;"))
  const auth = await post("/oauth/authorize", form, { origin: base, cookie })
  assert.equal(auth.status, 303)
  const dest = new URL(auth.headers.get("location")!)
  assert.equal(dest.searchParams.get("iss"), base)
  const exchange = {
    grant_type: "authorization_code",
    client_id: reg.client_id,
    code: dest.searchParams.get("code")!,
    redirect_uri: callback,
    code_verifier: verifier,
  }
  const token = (data: Record<string, string>) => post("/oauth/token", new URLSearchParams(data))
  assert.equal((await token({ ...exchange, code_verifier: "invalid" })).status, 400)
  assert.equal((await token({ ...exchange, resource: origin })).status, 400)
  const grant = await (await token(exchange)).json()
  assert.equal((await token(exchange)).status, 400)
  assert.equal((await call("folo_list", {}, grant.refresh_token)).status, 401)
  const run = async (name: string, args: unknown) =>
    JSON.parse((await (await call(name, args, grant.access_token)).json()).result.content[0].text)
  const page = await run("folo_list", { afterId: 0, limit: 1 })
  assert.equal(page.nextAfterId, 1)
  assert.equal(page.hasMore, true)
  assert.equal(page.items[0].unread, true)
  const next = await run("folo_list", { afterId: page.nextAfterId })
  assert.equal(next.items[0].id, 2)
  assert.equal(next.hasMore, false)
  assert.equal(next.items[0].unread, false)
  assert.equal((await run("folo_list", { afterId: 2 })).items.length, 0)
  assert.equal((await run("folo_read", { id: 1 })).text, "Hello")
  assert.equal((await run("folo_read", { id: 1 })).unread, true)
  assert.equal((await run("folo_read", { id: 2 })).unread, false)
  assert.equal(db.prepare("SELECT sum(seen) s FROM articles").get()?.s, 1)
  assert.throws(() => db.exec("DELETE FROM articles"), /readonly/)
  assert.ok((await (await call("folo_read", { id: "0 OR 1" }, grant.access_token)).json()).error)
  const renew = {
    grant_type: "refresh_token",
    client_id: reg.client_id,
    refresh_token: grant.refresh_token,
  }
  assert.equal((await token(renew)).status, 200)
  assert.equal((await token(renew)).status, 400)
  await post("/oauth/revoke", new URLSearchParams({ token: grant.access_token }))
  assert.equal((await call("folo_read", { id: 1 }, grant.access_token)).status, 401)
})
