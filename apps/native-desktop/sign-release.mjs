// Run on the trusted build host. The web server only receives signed public output.
import { createHash, createPrivateKey, sign } from "node:crypto"
import {
  closeSync,
  constants,
  copyFileSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

const [action, channel, output, input, version, build, ...rest] = process.argv.slice(2)
const channels = new Set(["macos-reader", "macos-qa", "windows-x64"])
if (!channels.has(channel) || !output || !input || rest.length)
  throw Error("Invalid release arguments")
const fd = openSync(
  process.env.FOLO_DESKTOP_SIGNING_KEY_FILE,
  constants.O_RDONLY | constants.O_NOFOLLOW,
)
const info = fstatSync(fd)
if (!info.isFile() || (process.platform !== "win32" && info.mode & 0o077))
  throw Error("Private signing file required")
const key = createPrivateKey(readFileSync(fd))
closeSync(fd)
if (key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw Error("Expected P-256 signing key")

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")
function signature(...fields) {
  return sign("sha256", Buffer.from(fields.join("\n") + "\n"), key).toString("base64")
}
function publish(directory, name, record) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const tmp = join(directory, "." + name + "." + process.pid)
  writeFileSync(tmp, JSON.stringify(record) + "\n", { flag: "wx", mode: 0o600 })
  renameSync(tmp, join(directory, name))
}

if (action === "release") {
  if (!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version) || !/^[1-9]\d{0,8}$/.test(build))
    throw Error("Invalid version")
  const max = channel === "windows-x64" ? 256 : 16
  const size = statSync(input).size
  if (!size || size > max * 1024 * 1024) throw Error("Unexpected package size")
  const sha256 = sha(readFileSync(input))
  const dir = join(output, channel)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, sha256 + (channel === "windows-x64" ? ".exe" : ".zip"))
  copyFileSync(input, file, constants.COPYFILE_EXCL)
  if (sha(readFileSync(file)) !== sha256) throw Error("Package copy mismatch")
  publish(dir, "latest.json", {
    channel,
    version,
    build: Number(build),
    size,
    sha256,
    signature: signature("FoloFree/update/1", channel, version, build, size, sha256),
  })
} else if (action === "profile") {
  const origin = new URL(input).origin
  if (
    !origin.startsWith("https://") ||
    origin !== input ||
    build ||
    (version && channel !== "macos-reader")
  )
    throw Error("Expected an HTTPS origin, optionally followed by the Mac login helper")
  const helper = version ? sha(readFileSync(version)) : "-"
  publish(output, "Reader.json", {
    channel,
    origin,
    helper,
    signature: signature("FoloFree/site/1", channel, origin, helper),
  })
} else throw Error("Expected release or profile")
