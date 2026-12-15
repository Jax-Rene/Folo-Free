#!/usr/bin/env bash
# Only a newly created CI emulator may trust this run's loopback certificate.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
export ANDROID_SERIAL=emulator-5554
export ANDROID_AVD_HOME="$RUNNER_TEMP/reader-avd"
export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
mkdir "$ANDROID_AVD_HOME"
if ! command -v tesseract >/dev/null; then
  sudo apt-get -qq update
  sudo apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng
fi
adb start-server
[[ -z "$(adb devices | tail -n +2 | tr -d '[:space:]')" ]]
sudo chgrp "$(id -g)" /dev/kvm
sudo chmod g+rw /dev/kvm
# Use stock AOSP, without Google services or a Play account.
image="system-images;android-33;default;x86_64"
sdkmanager "$image" emulator platform-tools "platforms;android-36" "build-tools;36.0.0" >/dev/null
avdmanager create avd --name reader --package "$image" --device pixel_4 <<<no
emulator @reader -port 5554 -no-snapshot -no-audio -no-window -no-boot-anim \
  -gpu swiftshader_indirect -writable-system -memory 4096 -cores 2 >"$RUNNER_TEMP/emulator.log" 2>&1 &
pid=$!
trap 'adb emu kill >/dev/null 2>&1 || true' EXIT
boot() {
  timeout 120 adb wait-for-device
  for attempt in {1..90}; do
    kill -0 "$pid" || { echo "Emulator process stopped" >&2; exit 1; }
    if [[ $(adb shell getprop sys.boot_completed | tr -d '\r') == 1 ]]; then return; fi
    sleep 2
  done
  echo "Emulator boot timed out" >&2
  exit 1
}
boot
[[ $(adb shell getprop ro.kernel.qemu | tr -d '\r') == 1 ]]
adb root
adb wait-for-device
adb disable-verity
adb reboot
sleep 5
boot
adb root
adb wait-for-device
adb remount
adb shell test -w /system/etc/security/cacerts
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
timeout 90 adb shell am wait-for-broadcast-idle >/dev/null
adb shell dumpsys webviewupdate | grep -F 'Current WebView package' || true
(cd "$1" && shasum -a 256 -c app-release.apk.sha256)
# Install the existing standalone app first as a coexistence fixture, never as an artifact.
keys=$(mktemp -d)
openssl rand -hex 24 > "$keys/pass"
keytool -genkeypair -alias ci -keyalg RSA -keystore "$keys/release.p12" -storetype PKCS12 \
  -storepass:file "$keys/pass" -dname CN=Fixture -validity 2
bash apps/selfhost-android/build.sh --public "$keys/fixture.apk" "$keys"
adb install "$keys/fixture.apk"
rm -rf "$keys"
adb install "$1/app-release.apk"
adb shell am start -W -n dev.jaxrene.folofree/.ReaderActivity | grep -F "Status: ok"
adb shell pm path dev.jaxrene.folofree
adb shell pm path dev.jaxrene.folo.selfhost.reader
adb shell am force-stop dev.jaxrene.folofree
echo 'PASS coexistence and standalone app launch'
export CHROMIUM_PATH
CHROMIUM_PATH=$(command -v google-chrome)
node selfhost/test/android-web.mjs --device
