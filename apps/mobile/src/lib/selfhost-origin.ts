/** Accept one HTTPS origin only, never a path, URL credentials or a placeholder. */
export const parseQAOrigin = (input: string) => {
  try {
    const value = input.trim()
    const url = new URL(value)
    if (
      url.protocol !== "https:" ||
      ![url.origin, `${url.origin}/`].includes(value) ||
      /(?:^|\.)invalid\.?$/i.test(url.hostname)
    )
      return null
    return url.origin
  } catch {
    return null
  }
}
