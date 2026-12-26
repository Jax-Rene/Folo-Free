/** Accept one HTTPS origin only, never a path, URL credentials or a placeholder. */
export const parseQAOrigin = (input: string) => {
  try {
    const value = input.trim()
    const normalized = value.toLowerCase().replace(/\/$/, "")
    const url = new URL(value)
    const canonical = url.origin.toLowerCase()
    const accepted = url.port ? [canonical] : [canonical, `${canonical}:443`]
    if (
      url.protocol !== "https:" ||
      url.port === "0" ||
      !accepted.includes(normalized) ||
      /(?:^|\.)invalid\.?$/i.test(url.hostname)
    )
      return null
    return url.origin
  } catch {
    return null
  }
}
