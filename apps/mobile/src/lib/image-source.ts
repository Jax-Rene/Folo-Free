export const resolveImageUri = (uri: string, apiUrl: string, isSelfhost: boolean): string => {
  if (isSelfhost && apiUrl && uri.startsWith("/") && !uri.startsWith("//")) {
    return `${apiUrl.replace(/\/+$/, "")}${uri}`
  }
  return uri.replace(/^http:\/\//, "https://")
}

export const isSameOriginAsApi = (uri: string, apiUrl: string): boolean => {
  try {
    return new URL(uri).origin === new URL(apiUrl).origin
  } catch {
    return false
  }
}

export const isSelfhostLocalIconPath = (uri?: string | null): boolean =>
  typeof uri === "string" && /^\/local\/icon\/\d+$/.test(uri)

export const resolveSelfhostSiteFavicon = (siteUrl?: string | null): string | undefined => {
  if (!siteUrl) return undefined
  try {
    const parsed = new URL(siteUrl)
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.host) {
      return undefined
    }
    return `https://${parsed.host}/favicon.ico`
  } catch {
    return undefined
  }
}
