import { getViewport } from "@follow/components/hooks/useViewport.js"
import { CircleProgress } from "@follow/components/icons/Progress.js"
import { MotionButtonBase } from "@follow/components/ui/button/index.js"
import { RootPortal } from "@follow/components/ui/portal/index.jsx"
import { useScrollViewElement } from "@follow/components/ui/scroll-area/hooks.js"
import { springScrollTo } from "@follow/utils/scroller"
import { cn } from "@follow/utils/utils"
import { useStore } from "jotai"
import { memo, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"

import { setAIPanelVisibility } from "~/atoms/settings/ai"
import { useUISettingKey } from "~/atoms/settings/ui"
import type { TocRef } from "~/components/ui/markdown/components/Toc"
import { Toc } from "~/components/ui/markdown/components/Toc"
import { useFeature } from "~/hooks/biz/useFeature"
import { useWrappedElement, useWrappedElementSize } from "~/providers/wrapped-element-provider"

const useReadPercent = () => {
  const y = 55
  const { h } = useWrappedElementSize()

  const scrollElement = useScrollViewElement()
  const [scrollTop, setScrollTop] = useState(0)

  useEffect(() => {
    const handler = () => {
      if (scrollElement) {
        setScrollTop(scrollElement.scrollTop)
      }
    }
    handler()
    scrollElement?.addEventListener("scroll", handler)
    return () => {
      scrollElement?.removeEventListener("scroll", handler)
    }
  }, [scrollElement])

  const store = useStore()
  const readPercent = useMemo(() => {
    const winHeight = getViewport(store).h
    const deltaHeight = Math.min(scrollTop, winHeight)

    return Math.floor(Math.min(Math.max(0, ((scrollTop - y + deltaHeight) / h) * 100), 100)) || 0
  }, [store, scrollTop, h])

  return [readPercent, scrollTop]
}

const BackTopIndicator: Component = memo(({ className }) => {
  const { t } = useTranslation()
  const [readPercent] = useReadPercent()
  const scrollElement = useScrollViewElement()
  const aiEnabled = useFeature("ai")

  return (
    <span
      className={cn(
        "mt-2 flex grow flex-col px-2 font-sans text-sm text-gray-800 dark:text-neutral-300",
        className,
      )}
    >
      <div className="flex items-center gap-2 tabular-nums">
        <CircleProgress percent={readPercent!} size={14} strokeWidth={2} />
        <span>{readPercent}%</span>
        <br />
      </div>
      {aiEnabled && (
        <MotionButtonBase
          onClick={() => {
            setAIPanelVisibility(true)
          }}
          className={cn(
            "mt-1 flex flex-nowrap items-center gap-2 text-sm opacity-50 transition-all duration-500 hover:opacity-100",
          )}
        >
          <i className="i-mgc-ai-cute-re" />
          <span>{t("entry_content.selection_toolbar.ask_ai")}</span>
        </MotionButtonBase>
      )}
      <MotionButtonBase
        onClick={() => {
          springScrollTo(0, scrollElement!)
        }}
        className={cn(
          "mt-1 flex flex-nowrap items-center gap-2 opacity-50 transition-all duration-500 hover:opacity-100",
          readPercent! > 10 ? "" : "pointer-events-none opacity-0",
        )}
      >
        <i className="i-mingcute-arrow-up-circle-line" />
        <span className="whitespace-nowrap">{t("entry_content.toc.back_to_top")}</span>
      </MotionButtonBase>
    </span>
  )
})

const TOC_MIN_RIGHT_GAP_PX = 140

export const ContainerToc = memo(
  ({
    ref,
    className,
    stickyClassName,
  }: ComponentType & {
    ref?: React.Ref<TocRef | null>
    className?: string
    stickyClassName?: string
  }) => {
    const wrappedElement = useWrappedElement()
    const scrollElement = useScrollViewElement()
    const { w: wrappedWidth } = useWrappedElementSize()
    const contentWidth = useUISettingKey("contentWidth")
    const isDefaultWidth = !contentWidth || contentWidth === "default"
    const [hasEnoughRightSpace, setHasEnoughRightSpace] = useState(false)

    useEffect(() => {
      if (isDefaultWidth || !wrappedElement || !scrollElement) {
        return
      }

      const updateSpace = () => {
        const rightGap =
          scrollElement.getBoundingClientRect().right - wrappedElement.getBoundingClientRect().right
        setHasEnoughRightSpace(rightGap >= TOC_MIN_RIGHT_GAP_PX)
      }

      updateSpace()
      const observer = new ResizeObserver(updateSpace)
      observer.observe(scrollElement)
      return () => {
        observer.disconnect()
      }
    }, [isDefaultWidth, scrollElement, wrappedElement, wrappedWidth])

    if (!isDefaultWidth && !hasEnoughRightSpace) {
      return null
    }

    return (
      <RootPortal to={wrappedElement!}>
        <div
          className={cn(
            "group absolute right-[-130px] top-0 h-full w-[100px]",
            isDefaultWidth ? "hidden @[770px]:block" : "block",
            className,
          )}
          data-hide-in-print
        >
          <div className={cn("sticky top-0", stickyClassName)}>
            <Toc
              ref={ref}
              className={cn(
                "flex flex-col animate-in fade-in-0 slide-in-from-bottom-12 easing-spring spring-soft",
                "max-h-[calc(100vh-100px)] overflow-auto scrollbar-none",
                isDefaultWidth
                  ? "items-end @[700px]:-translate-x-12 @[800px]:-translate-x-4 @[900px]:translate-x-0 @[900px]:items-start"
                  : "items-start",
              )}
            />
            <BackTopIndicator
              className={
                isDefaultWidth
                  ? "@[700px]:-translate-x-4 @[800px]:-translate-x-8 @[900px]:translate-x-0 @[900px]:items-start"
                  : "items-start"
              }
            />
          </div>
        </div>
      </RootPortal>
    )
  },
)
