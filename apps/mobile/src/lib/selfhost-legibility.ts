import type { TextStyle } from "react-native"

interface SelfhostEntryTextClasses {
  secondary: string
  tertiary: string
}

interface SelfhostAvatarInitialsPresentation {
  text: string
  containerClassName: string
  textClassName: string
  textStyle: Pick<
    TextStyle,
    "fontSize" | "lineHeight" | "includeFontPadding" | "textAlignVertical"
  > & { fontSize: number }
}

// Contrast-checked static NativeWind classes (light on #FFFFFF/#F2F2F7, dark on #000000/#1C1C1E/#2C2C2E).
// Preserves Title (label) > Secondary (source/duration/summary) > Tertiary (time/separator) hierarchy.
const SELFHOST_ENTRY_TEXT_CLASSES: SelfhostEntryTextClasses = {
  secondary: "text-[#52525b] dark:text-[#c2c2c7]",
  tertiary: "text-[#64646b] dark:text-[#ababaf]",
}

const UPSTREAM_ENTRY_TEXT_CLASSES: SelfhostEntryTextClasses = {
  secondary: "text-secondary-label",
  tertiary: "text-tertiary-label",
}

export const getEntryMetaTextClasses = (selfhostQA: boolean): SelfhostEntryTextClasses =>
  selfhostQA ? SELFHOST_ENTRY_TEXT_CLASSES : UPSTREAM_ENTRY_TEXT_CLASSES

const SMALL_AVATAR_SINGLE_INITIAL_THRESHOLD = 32

export const getUserAvatarInitialsPresentation = (
  name: string,
  size: number,
  selfhostQA: boolean,
): SelfhostAvatarInitialsPresentation => {
  if (!selfhostQA) {
    return {
      text: name.slice(0, 2),
      containerClassName: "bg-tertiary-system-fill",
      textClassName: "text-secondary-label",
      textStyle: {
        fontSize: size / 3,
      },
    }
  }

  const trimmed = name.trim()
  const chars = Array.from(trimmed || name)
  const maxChars = size < SMALL_AVATAR_SINGLE_INITIAL_THRESHOLD ? 1 : 2
  const fontSize = Math.round(size * (maxChars === 1 ? 0.5 : 0.375))
  const lineHeight = Math.min(size, Math.round(fontSize * 1.2))

  return {
    text: chars.slice(0, maxChars).join(""),
    containerClassName: "bg-[#e5e5ea] dark:bg-[#3a3a3c]",
    textClassName: "font-semibold text-[#1c1c1e] dark:text-[#f2f2f7]",
    textStyle: {
      fontSize,
      lineHeight,
      includeFontPadding: false,
      textAlignVertical: "center",
    },
  }
}
