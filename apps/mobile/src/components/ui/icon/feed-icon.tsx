import type { FeedViewType } from "@follow/constants"
import type { FeedSchema } from "@follow/database/schemas/types"
import { cn } from "@follow/utils"
import { useRecyclingState } from "@shopify/flash-list"
import type { ImageLoadEventData } from "expo-image"
import type { ReactNode } from "react"
import { useCallback, useMemo } from "react"
import { StyleSheet, View } from "react-native"

import { getFeedIconSource } from "@/src/lib/image"

import type { ImageProps } from "../image/Image"
import { Image } from "../image/Image"
import { FallbackIcon } from "./fallback-icon"

export type FeedIconRequiredFeed = Pick<
  FeedSchema,
  "ownerUserId" | "id" | "title" | "url" | "image"
> & {
  type: FeedViewType
  siteUrl?: string
}
export type FeedIconFeed = FeedIconRequiredFeed | FeedSchema

interface FeedIconProps {
  feed?: FeedIconFeed
  fallbackUrl?: string
  className?: string
  size?: number
  siteUrl?: string
  /**
   * Image loading error fallback to site icon
   */
  fallback?: boolean
  fallbackElement?: ReactNode
}
export function FeedIcon({
  feed,
  fallbackUrl,
  className,
  size = 20,
  fallback,
  fallbackElement,
  siteUrl,
  onLoad,
  onError,
  ...props
}: FeedIconProps & ImageProps) {
  const src = useMemo(() => {
    return getFeedIconSource(feed, siteUrl, fallback)
  }, [fallback, feed, siteUrl])

  const [isError, setIsError] = useRecyclingState(false, [src])
  const [isLoaded, setIsLoaded] = useRecyclingState(false, [src])

  const handleError = useCallback(
    (e: Parameters<NonNullable<ImageProps["onError"]>>[0]) => {
      setIsError(true, true)
      onError?.(e)
    },
    [onError, setIsError],
  )
  const handleLoad = useCallback(
    (e: ImageLoadEventData) => {
      setIsLoaded(true, true)
      onLoad?.(e)
    },
    [onLoad, setIsLoaded],
  )

  if (!src || isError) {
    return (
      <FallbackIcon title={feed?.title ?? ""} size={size} className={cn("rounded", className)} />
    )
  }
  return (
    <View style={{ width: size, height: size }}>
      {!isLoaded && (
        <FallbackIcon title={feed?.title ?? ""} size={size} className={cn("rounded", className)} />
      )}
      <Image
        proxy={{
          width: size,
          height: size,
        }}
        className={cn("rounded", className)}
        style={[{ height: size, width: size }, !isLoaded && styles.hiddenLoadingImage]}
        source={{ uri: src }}
        onLoad={handleLoad}
        onError={handleError}
        {...props}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  hiddenLoadingImage: {
    position: "absolute",
    top: 0,
    left: 0,
    opacity: 0,
  },
})
