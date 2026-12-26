import { cn } from "@follow/utils"
import { useEffect } from "react"
import type { PressableProps } from "react-native"
import Animated, {
  cancelAnimation,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated"
import { useColor } from "react-native-uikit-colors"

import { accentColor } from "@/src/theme/colors"

import { PlatformActivityIndicator } from "../ui/loading/PlatformActivityIndicator"
import { ReAnimatedPressable } from "./AnimatedComponents"

export function SubmitButton({
  isLoading,
  title,
  highContrast = false,
  ...props
}: PressableProps & { isLoading?: boolean; title: string; highContrast?: boolean }) {
  const disabled = props.disabled || isLoading
  const useDisabledSurface = Boolean(disabled && !(isLoading && highContrast))
  const disableColor = useColor("gray6")
  const disabledTextColor = useColor(highContrast ? "secondaryLabel" : "gray2")
  const textColor = highContrast ? "#171717" : "white"

  const disabledValue = useSharedValue(highContrast && !useDisabledSurface ? 0 : 1)
  useEffect(() => {
    cancelAnimation(disabledValue)
    disabledValue.value = withTiming(useDisabledSurface ? 1 : 0)
  }, [useDisabledSurface, disabledValue])

  const buttonStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(disabledValue.value, [1, 0], [disableColor, accentColor]),
  }))

  const textStyle = useAnimatedStyle(() => ({
    color: interpolateColor(disabledValue.value, [1, 0], [disabledTextColor, textColor]),
  }))

  return (
    <ReAnimatedPressable
      {...props}
      disabled={disabled}
      style={[buttonStyle, props.style]}
      className={cn(
        "flex flex-row items-center justify-center rounded-2xl",
        highContrast ? "min-h-12 py-2" : "h-[48]",
        props.className,
      )}
    >
      {isLoading ? (
        <PlatformActivityIndicator color={textColor} />
      ) : (
        <Animated.Text className="text-center text-xl font-semibold" style={textStyle}>
          {title}
        </Animated.Text>
      )}
    </ReAnimatedPressable>
  )
}
