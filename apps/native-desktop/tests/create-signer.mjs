import { generateKeyPairSync } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const root = process.argv[2]
mkdirSync(root, { mode: 0o700 })
const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
writeFileSync(join(root, "private.pem"), privateKey.export({ type: "pkcs8", format: "pem" }), {
  mode: 0o600,
  flag: "wx",
})
writeFileSync(
  join(root, "public.txt"),
  publicKey.export({ type: "spki", format: "der" }).toString("base64"),
)
