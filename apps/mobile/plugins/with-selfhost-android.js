const { AndroidConfig, withAndroidManifest, withSettingsGradle } = require("expo/config-plugins")

// The isolated reader has no push registration or store billing. Keep both SDKs out
// of this build too, without modifying the dependency or changing other profiles.
module.exports = (config) => {
  const reader = withAndroidManifest(config, (mod) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults)
    const name = "expo.modules.follownative.updates.ReaderInstallReceiver"
    app.receiver ??= []
    if (!app.receiver.some((receiver) => receiver.$["android:name"] === name)) {
      app.receiver.push({ $: { "android:name": name, "android:exported": "false" } })
    }
    return mod
  })
  return withSettingsGradle(reader, (mod) => {
    const call = "expoAutolinking.useExpoModules()"
    const exclude = "expoAutolinking.exclude = ['expo-iap', 'expo-notifications']"
    const { contents } = mod.modResults
    if (!contents.includes(call)) throw new Error("Missing Expo autolinking in settings.gradle")
    if (!contents.includes(exclude)) {
      mod.modResults.contents = contents.replace(call, `${exclude}\n${call}`)
    }
    return mod
  })
}
