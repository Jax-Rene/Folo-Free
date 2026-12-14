// Firebase Messaging reads its default app while constructing the React host,
// before the JS guards for push, analytics and App Check can run.
const qa = process.env.PROFILE === "selfhost-android-qa"

module.exports = {
  dependencies: qa
    ? Object.fromEntries(
        Object.keys(require("./package.json").dependencies)
          .filter((name) => name.startsWith("@react-native-firebase/"))
          .map((name) => [name, { platforms: { android: null } }]),
      )
    : {},
}
