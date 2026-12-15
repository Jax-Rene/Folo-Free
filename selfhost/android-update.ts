import { constants } from "node:fs"
import { open, readFile } from "node:fs/promises"
import type { ServerResponse } from "node:http"
import { pipeline } from "node:stream/promises"

import { join } from "pathe"

import { Problem } from "./feeds.ts"

// The operator publishes the signed APK first and atomically replaces latest.json last.
// Neither an arbitrary URL nor a caller-controlled filename is ever served.
export async function androidUpdate(directory?: string) {
  if (!directory) return null
  const source = await readFile(join(directory, "latest.json"), "utf8").catch((error) => {
    if (error.code === "ENOENT") return null
    throw error
  })
  if (source === null) return null
  const { packageName, versionCode, versionName, sha256, size } = JSON.parse(source)
  if (
    packageName !== "dev.jaxrene.folo.selfhost.reader" ||
    !Number.isSafeInteger(versionCode) ||
    versionCode < 1 ||
    versionCode > 2_100_000_000 ||
    typeof versionName !== "string" ||
    !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(versionName) ||
    typeof sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 256 * 1024 * 1024
  )
    throw new Problem(503, "Invalid Android release")
  return { packageName, versionCode, versionName, sha256, size }
}

export async function sendAndroidUpdate(
  res: ServerResponse,
  directory: string | undefined,
  digest: string,
) {
  const release = await androidUpdate(directory)
  if (!directory || !release || digest !== release.sha256)
    throw new Problem(404, "No matching Android release")
  const file = await open(
    join(directory, `${release.sha256}.apk`),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  )
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size !== release.size)
      throw new Problem(503, "Android package unavailable")
    res.writeHead(200, {
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Length": info.size,
      "Content-Disposition": 'attachment; filename="Folo-Free.apk"',
    })
    await pipeline(file.createReadStream({ autoClose: false }), res)
  } finally {
    await file.close()
  }
}
