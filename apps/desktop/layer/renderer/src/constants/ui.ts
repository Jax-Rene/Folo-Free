import type { ContentWidth } from "@follow/shared/settings/interface"

export const ElECTRON_CUSTOM_TITLEBAR_HEIGHT = 30
// export const ELECTRON_WINDOWS_RADIUS = 12

export const readableContentMaxWidthClassName =
  "max-w-[clamp(45ch,60vw,65ch)] print:max-w-[calc(100vw-2rem)]"

export const readableContentMaxWidthClassNameMap: Record<ContentWidth, string> = {
  default: readableContentMaxWidthClassName,
  medium: "max-w-[clamp(45ch,75vw,82ch)] print:max-w-[calc(100vw-2rem)]",
  wide: "max-w-[clamp(45ch,85vw,105ch)] print:max-w-[calc(100vw-2rem)]",
  full: "max-w-full print:max-w-[calc(100vw-2rem)]",
}

export const getReadableContentMaxWidthClassName = (width?: ContentWidth): string =>
  (width && readableContentMaxWidthClassNameMap[width]) || readableContentMaxWidthClassName

export const getReadableContentHorizontalPaddingClassName = (width?: ContentWidth): string =>
  width === "full" ? "px-4 @[770px]:px-14" : "px-4"
