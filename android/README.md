# Peyk for Android

Open this directory in Android Studio with SDK Platform 36, a Gradle JDK of 17 or 21 and an Android 8.0+ device (API 26). On Windows run `./gradlew.bat :app:assembleDebug`. The debug APK goes under `app/build/outputs/apk/debug/`.

For Play releases, bump both version fields in `app/build.gradle` and run
`./gradlew.bat :app:bundleRelease`. Sign the resulting AAB under
`app/build/outputs/bundle/release/` with the Peyk upload key and verify it with
`jarsigner -verify` before uploading. The local `android/peyk-upload.p12`
is ignored by Git. Enter its password at signing time and keep a separate
secure backup of the key. Firebase Admin credentials belong on the server.

The Android package is `com.cettek.peyk`. Place the matching Firebase Android config in `app/google-services.json` locally. Gradle only applies Google Services when this ignored file exists. Configuration alone does not enable push delivery.

The app opens https://peyk.emirhanc.com in Android System WebView. It uses its own cookie store. Sign in once inside the app. Keep Android System WebView current. The web client is served by the site and is not bundled in the APK. Ordinary external links open outside Peyk.

On initial page load, the app briefly waits for the web client to mark and focus the blank-chat composer, then requests the keyboard. This happens once per app start, only while the window has focus, and touching the page cancels it. This requires the matching web client and should be checked on a device with the installed keyboard.

## Image input

The keyboard connection advertises PNG, JPEG, WebP and GIF. It reads the selected content URI on a worker, releases the temporary grant and sends the validated image to the exact HTTPS origin. The 12 MiB input cap bounds memory used during transfer. The page still applies its normal attachment and model limits.

The app installs `res/raw/attach.js` in the main page. It uses the focused composer’s multiple image picker, including the inline question editor. Keep that selector in sync with ComposerBar.vue. A changed URL, removed picker or lost editor focus cancels delivery. No clipboard polling, device storage permission, automatic send or server API change is involved.

For device review, type a draft, pick a screenshot from Gboard’s clipboard and check that one removable preview appears above the unchanged text. Repeat in an edited message. Confirm the regular image picker, back navigation, rotation and keyboard dismissal.

## Notifications

Build with the local Android Firebase config for `com.cettek.peyk`. Use
Gradle JDK 21 if the IDE defaults to JDK 25. Devices need Google Play services
and a WebView supporting AndroidX WebMessageListener. After the matching
web/server build is deployed, sign in and enable Notifications under Appearance.
The native permission prompt appears on Android 13 and later. Enabling
notifications registers the token with the signed-in account. App startup
refreshes that registration. Switching off or signing out removes it.

FCM notification messages are shown in the background. Tapping one opens
the corresponding chat under the current session. A visible app shows the
answer in chat. The Chrome/PWA subscription is independent, so turn it off
if both installations notify you. See [server configuration](../docs/deploy.md#android-answer-notifications).

The Peyk origin can request audio capture on demand. Keep both RECORD_AUDIO (runtime microphone permission) and MODIFY_AUDIO_SETTINGS (WebView communication device routing). Verify actual recording and live audio after granting access. Check the system prompt on first recording, denial, retry, and recording after approval. Photo capture delegates to the system camera with a temporary output URI. Download links and generated blobs use the Android document picker on WebViews supporting binary web messages. Test capture, cancellation, authenticated documents and exported ZIPs. Run `node android/media.test.mjs` for the bridge test.
