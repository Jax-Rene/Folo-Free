import "vite/client"
import "../../../../packages/types/react-global"
import "../../../../packages/types/global"

interface Bridge {
  measure: () => void
  setContentHeight: (height: number) => void
  adjustScroll?: (deltaY: number) => void
  previewImage: (data: { imageUrls: string[]; index: number }) => void
  seekAudio: (time: number) => void
}

declare global {
  export const bridge: Bridge
}

export {}
