import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"

import { createApp } from "../../../selfhost/server.ts"
import { Store } from "../../../selfhost/store.ts"

const store = new Store(":memory:", async (url) => ({
  url,
  type: "application/xml",
  bytes: Buffer.from(
    "<rss version='2.0'><channel><title>Fixture</title><link>https://example.org/</link><item><guid>one</guid><title>First article</title><description>Reading on macOS.</description></item></channel></rss>",
  ),
}))
await store.subscribe({ url: "https://example.org/feed", title: "Fixture", category: "" })
const password = randomBytes(32).toString("hex")
const server = createApp(store, {
  password,
  key: "mock",
  send: async () => Response.json({ choices: [{ message: { content: "Test summary" } }] }),
})
server.listen(0, "127.0.0.1")
await once(server, "listening")
try {
  const child = spawn(process.argv[2], [`http://127.0.0.1:${server.address().port}`], {
    stdio: ["pipe", "inherit", "inherit"],
    timeout: 90000,
  })
  child.stdin.end(password)
  const [code] = await once(child, "exit")
  process.exitCode = code ?? 1
} finally {
  server.closeAllConnections()
  server.close()
  store.db.close()
}
