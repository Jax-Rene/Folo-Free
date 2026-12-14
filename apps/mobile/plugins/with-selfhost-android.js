const { withSettingsGradle } = require("expo/config-plugins")

// The isolated reader has no push registration or store billing. Keep both SDKs out
// of this build too, without modifying the dependency or changing other profiles.
module.exports = (config) =>
  withSettingsGradle(config, (mod) => {
    const call = "expoAutolinking.useExpoModules()"
    const exclude = "expoAutolinking.exclude = ['expo-iap', 'expo-notifications']"
    const { contents } = mod.modResults
    if (!contents.includes(call)) throw new Error("Missing Expo autolinking in settings.gradle")
    if (!contents.includes(exclude)) {
      mod.modResults.contents = contents.replace(call, `${exclude}\n${call}`)
    }
    return mod
  })
