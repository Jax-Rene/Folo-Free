import { createBuildSafeHeaders } from "@follow/utils/headers"
import { getImageLoadUrls, IMAGE_PROXY_URL } from "@follow/utils/img-proxy"
import ImageEditor from "@react-native-community/image-editor"
import * as FileSystem from "expo-file-system/legacy"
import type { ImageProps, ImageSource } from "expo-image"
import { Asset, usePermissions } from "expo-media-library"
import * as Sharing from "expo-sharing"
import { t } from "i18next"
import { useCallback } from "react"
import { Image } from "react-native"

import { getCookie, getSyncCookieHeader } from "@/src/lib/auth"
import {
  buildSelfhostImageHeaders,
  isSameOriginAsApi,
  resolveImageUri,
} from "@/src/lib/image-source"
import { isAndroid, isNative } from "@/src/lib/platform"
import { proxyEnv } from "@/src/lib/proxy-env"
import { isSelfhostQA, selfhostQAOrigin } from "@/src/lib/selfhost-config"
import {
  resolveSelfhostProtectedMediaUrl,
  runWithSelfhostProtectedMediaFile,
} from "@/src/lib/selfhost-media"
import {
  ensureSelfhostTempMediaStartupCleanup,
  markSelfhostTempMediaActive,
  unmarkSelfhostTempMediaActive,
} from "@/src/lib/selfhost-media-cache-cleanup"
import { selfhostQAFetch, selfhostQANativeHeader, selfhostQAScheme } from "@/src/lib/selfhost-qa"
import { toast } from "@/src/lib/toast"

const buildSafeHeaders = createBuildSafeHeaders(proxyEnv.WEB_URL, [
  IMAGE_PROXY_URL,
  proxyEnv.API_URL,
])

// Type guard to check if source is an ImageSource with uri property
function isImageSourceWithUri(
  source: ImageProps["source"],
): source is ImageSource & { uri: string } {
  return (
    source !== null &&
    typeof source === "object" &&
    !Array.isArray(source) &&
    "uri" in source &&
    typeof source.uri === "string"
  )
}

/**
 * The sources to load an image from, as `[fallback, primary]`. An image with a `proxy` size loads
 * the resized copy from the image proxy when the plan allows it, and the original otherwise; see
 * `getImageLoadUrls` for the fallback of each.
 */
export const getAllSources = (
  source: ImageProps["source"],
  proxy?: {
    width?: number
    height?: number
  },
  canUseProxy = false,
) => {
  if (!isImageSourceWithUri(source)) {
    console.warn("Invalid image source", source)
    return [undefined, undefined] as const
  }

  const resolvedUri = resolveImageUri(source.uri, proxyEnv.API_URL, isSelfhostQA)
  const isSameOriginSelfhost = isSelfhostQA && isSameOriginAsApi(resolvedUri, proxyEnv.API_URL)
  const headers: Record<string, string> = isSameOriginSelfhost
    ? buildSelfhostImageHeaders({
        sourceHeaders: source.headers,
        cookie: getSyncCookieHeader(),
        nativeHeader: selfhostQANativeHeader,
        expoOrigin: `${selfhostQAScheme}://`,
      })
    : {
        ...buildSafeHeaders({ url: resolvedUri }),
        ...source.headers,
      }

  const safeSource: ImageProps["source"] = {
    width: proxy?.width,
    height: proxy?.height,
    ...source,
    uri: resolvedUri,
    headers,
  }

  // Never forward the configured server URL to an upstream image proxy.
  if (isSelfhostQA || (!proxy?.height && !proxy?.width)) {
    return [safeSource, safeSource] as const
  }

  const [primaryUri, fallbackUri] = getImageLoadUrls({
    url: resolvedUri,
    width: proxy?.width ? proxy?.width * 3 : undefined,
    height: proxy?.height ? proxy?.height * 3 : undefined,
    canUseProxy,
  })

  return [
    { ...safeSource, uri: fallbackUri },
    { ...safeSource, uri: primaryUri },
  ] as const satisfies readonly ImageProps["source"][]
}

const getImageData = async (imageUrl: string) => {
  let size = await Image.getSize(imageUrl)

  // Workaround for Android where the size returned by Image.getSize is not accurate for remote images
  // Learn more https://github.com/facebook/react-native/issues/33498
  if (isAndroid) {
    size = {
      width: size.width * 10,
      height: size.height * 10,
    }
  }

  const croppedImage = await ImageEditor.cropImage(imageUrl, {
    offset: {
      x: 0,
      y: 0,
    },
    size,
    format: "png",
    includeBase64: true,
  })

  return croppedImage
}

const deleteCacheTempFile = async (filePath: string): Promise<void> => {
  try {
    await FileSystem.deleteAsync(filePath, { idempotent: true })
  } catch {
    // Ignore cleanup errors for temporary cache files
  }
}

const writeCacheTempFile = async (filename: string, base64: string): Promise<string> => {
  if (!FileSystem.cacheDirectory) {
    throw new Error("Cache directory is not available")
  }
  const fileUri = await FileSystem.getInfoAsync(FileSystem.cacheDirectory)
  const baseDir = fileUri.uri.replace(/\/+$/, "")
  const filePath = `${baseDir}/${filename}`
  try {
    await FileSystem.writeAsStringAsync(filePath, base64, {
      encoding: FileSystem.EncodingType.Base64,
    })
  } catch (error) {
    await deleteCacheTempFile(filePath)
    throw error
  }
  return filePath
}

const writeProtectedCacheTempFile = async (filename: string, base64: string): Promise<string> => {
  await ensureSelfhostTempMediaStartupCleanup()
  markSelfhostTempMediaActive(filename)
  try {
    return await writeCacheTempFile(filename, base64)
  } catch (error) {
    unmarkSelfhostTempMediaActive(filename)
    throw error
  }
}

const deleteProtectedCacheTempFile = async (filePath: string): Promise<void> => {
  try {
    await deleteCacheTempFile(filePath)
  } finally {
    unmarkSelfhostTempMediaActive(filePath)
  }
}

const createTempFile = async (base64: string, filename: string) => {
  const filePath = await writeCacheTempFile(filename, base64)
  return {
    filePath,
    cleanup: () => deleteCacheTempFile(filePath),
  }
}

export function extractFilenameFromUrl(uri: string): string {
  // Extract actual filename from URL, removing any query parameters
  const urlWithoutParams = uri.split(/[?#]/).at(0)
  const lastSegment = urlWithoutParams?.split("/").pop() || "image"
  return lastSegment
}

export async function shareImage({ uri }: { uri: string }) {
  try {
    if (await Sharing.isAvailableAsync()) {
      await shareAvailableImage(uri)
      return
    }
  } catch {
    // Never expose private file paths or media URLs in notifications.
  }
  toast.error(t("image.share_failed"))
}

async function shareAvailableImage(uri: string) {
  const protectedMediaUrl = resolveSelfhostProtectedMediaUrl(uri, selfhostQAOrigin, isSelfhostQA)
  if (protectedMediaUrl) {
    await runWithSelfhostProtectedMediaFile({
      url: protectedMediaUrl,
      origin: selfhostQAOrigin,
      isSelfhost: isSelfhostQA,
      fetchFn: selfhostQAFetch,
      getCookie,
      nativeHeader: selfhostQANativeHeader,
      expoOrigin: `${selfhostQAScheme}://`,
      writeTempFile: writeProtectedCacheTempFile,
      deleteTempFile: deleteProtectedCacheTempFile,
      action: async ({ filePath, mimeType }) => {
        await Sharing.shareAsync(filePath, {
          mimeType,
          dialogTitle: t("image.share"),
        })
      },
    })
    return
  }

  const croppedImage = await getImageData(uri)
  const filename = `${extractFilenameFromUrl(uri)}.png`

  const { filePath, cleanup } = await createTempFile(croppedImage.base64, filename)
  try {
    await Sharing.shareAsync(filePath, {
      mimeType: "image/png",
      dialogTitle: t("image.share"),
    })
  } finally {
    await cleanup()
  }
}

export const saveImageToMediaLibrary = async ({ uri }: { uri: string }) => {
  const protectedMediaUrl = resolveSelfhostProtectedMediaUrl(uri, selfhostQAOrigin, isSelfhostQA)
  if (protectedMediaUrl) {
    await runWithSelfhostProtectedMediaFile({
      url: protectedMediaUrl,
      origin: selfhostQAOrigin,
      isSelfhost: isSelfhostQA,
      fetchFn: selfhostQAFetch,
      getCookie,
      nativeHeader: selfhostQANativeHeader,
      expoOrigin: `${selfhostQAScheme}://`,
      writeTempFile: writeProtectedCacheTempFile,
      deleteTempFile: deleteProtectedCacheTempFile,
      action: async ({ filePath }) => {
        await Asset.create(filePath)
      },
    })
    return
  }

  const croppedImage = await getImageData(uri)
  const filename = `${extractFilenameFromUrl(uri)}.png`
  const { filePath, cleanup } = await createTempFile(croppedImage.base64, filename)
  try {
    await Asset.create(filePath)
  } finally {
    await cleanup()
  }
}

/**
 * Same as `saveImageToMediaLibrary`, but also handles permissions and toasts
 *
 * Ported from https://github.com/bluesky-social/social-app/blob/a0ea634349fd7eac40d72dbd57339f1d6c53a117/src/lib/media/save-image.ts
 *
 * @example
 * ```ts
 * const saveImageToAlbum = useSaveImageToMediaLibrary()
 * ```
 */
export function useSaveImageToMediaLibrary() {
  const [permissionResponse, requestPermission, getPermission] = usePermissions({
    writeOnly: true,
  })
  return useCallback(
    async (uri: string) => {
      if (!isNative) {
        throw new Error("useSaveImageToMediaLibrary is native only")
      }

      async function save() {
        try {
          await saveImageToMediaLibrary({ uri })
          toast.success(t("image.saved"))
        } catch {
          toast.error(t("image.save_failed"))
        }
      }

      const permission = permissionResponse ?? (await getPermission())

      if (permission.granted) {
        await save()
      } else {
        if (permission.canAskAgain) {
          // request again once
          const askAgain = await requestPermission()
          if (askAgain.granted) {
            await save()
          } else {
            // since we've been explicitly denied, show a toast.
            toast.error(t("image.permission_required"), {
              duration: 5000,
            })
          }
        } else {
          toast.info(t("image.permission_denied"), {
            duration: 5000,
          })
        }
      }
    },
    [permissionResponse, requestPermission, getPermission],
  )
}
