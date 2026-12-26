import { UserRole } from "@follow/constants"
import { cn } from "@follow/utils/utils"
import type { Image as ExpoImage } from "expo-image"
import { useCallback, useEffect, useState } from "react"
import { Pressable, Text, View } from "react-native"
import { measure, runOnJS, runOnUI, useAnimatedRef } from "react-native-reanimated"

import { PowerIcon } from "@/src/icons/power"
import { User4CuteFiIcon } from "@/src/icons/user_4_cute_fi"
import { isSelfhostLocalIconPath } from "@/src/lib/image-source"
import { isSelfhostQA } from "@/src/lib/selfhost-config"
import { getUserAvatarInitialsPresentation } from "@/src/lib/selfhost-legibility"
import { accentColor } from "@/src/theme/colors"

import { Image } from "../image/Image"
import { useLightboxControls } from "../lightbox/lightboxState"

interface UserAvatarProps {
  image?: string | null
  size?: number
  name?: string | null
  className?: string
  color?: string
  preview?: boolean
  role?: UserRole | null
}
export const UserAvatar = ({
  image,
  size = 24,
  name,
  className,
  color,
  preview = true,
  role,
}: UserAvatarProps) => {
  const { openLightbox } = useLightboxControls()
  const aviRef = useAnimatedRef<ExpoImage>()
  const effectiveImage = isSelfhostQA && isSelfhostLocalIconPath(image) ? null : image
  const [hasError, setHasError] = useState(false)
  useEffect(() => {
    setHasError(false)
  }, [effectiveImage])
  const onPreview = useCallback(() => {
    runOnUI(() => {
      "worklet"

      if (!effectiveImage || hasError) {
        return
      }
      const rect = measure(aviRef)
      runOnJS(openLightbox)({
        images: [
          {
            uri: effectiveImage,
            thumbUri: effectiveImage,
            thumbDimensions: null,
            thumbRect: rect,
            dimensions: rect
              ? {
                  height: rect.height,
                  width: rect.width,
                }
              : null,
            type: "image",
          },
        ],
        index: 0,
      })
    })()
  }, [aviRef, effectiveImage, hasError, openLightbox])
  const avatarBadge =
    role && role !== UserRole.Free && role !== UserRole.Trial ? (
      <View
        className="absolute bottom-0 right-0 rounded-full"
        style={{
          width: size / 3,
          height: size / 3,
        }}
      >
        <PowerIcon color={accentColor} width={size / 3} height={size / 3} />
      </View>
    ) : null
  if (!effectiveImage || hasError) {
    const initials = name ? getUserAvatarInitialsPresentation(name, size, isSelfhostQA) : null
    return (
      <View
        // Without a fill, as while signed out, this view is flattened away. Android creates it with
        // only the props that changed once the name arrives, so it would lose its round corners.
        collapsable={false}
        className={cn(
          "items-center justify-center rounded-full",
          initials?.containerClassName,
          className,
        )}
        style={{
          width: size,
          height: size,
        }}
      >
        {initials ? (
          <Text
            allowFontScaling={false}
            className={cn("text-center uppercase", initials.textClassName)}
            style={initials.textStyle}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {initials.text}
          </Text>
        ) : (
          <User4CuteFiIcon width={size} height={size} color={color} />
        )}
        {avatarBadge}
      </View>
    )
  }
  const imageContent = (
    <View className="relative">
      <Image
        ref={aviRef}
        source={{
          uri: effectiveImage,
        }}
        className={cn("rounded-full", className)}
        style={{
          width: size,
          height: size,
        }}
        proxy={{
          width: size,
          height: size,
        }}
        onError={() => setHasError(true)}
      />
      {avatarBadge}
    </View>
  )
  return preview ? <Pressable onPress={onPreview}>{imageContent}</Pressable> : imageContent
}
