# Photoframe Android app

Run Android commands from the repository root:

```sh
./scripts/android-gradle.sh --version
./scripts/android-gradle.sh projects
```

Use this launcher rather than bare `gradle`/`gradlew`. It selects the approved
user-local tools and puts **all** Java/Android homes, Gradle caches, downloads,
temporary files and signing state on the mounted data volume. Project `.gradle/`
and build outputs also stay in this repository on that volume. It clears inherited
JVM-option variables that could override these locations. It does not change shell
profiles, system Java defaults, packages, services or device state.

Verify the effective JVM/storage configuration, including conflicting inherited
options, with this focused regression check:

```sh
env _JAVA_OPTIONS='-Djava.io.tmpdir=/tmp -Duser.home=/home/devops -XX:+UsePerfData' \
  JDK_JAVA_OPTIONS='-Djava.io.tmpdir=/tmp' JAVA_OPTS='-Duser.home=/home/devops' \
  GRADLE_OPTS='-Dgradle.user.home=/tmp/gradle' \
  ./scripts/android-gradle.sh -I "$PWD/android/test-toolchain.init.gradle" help
```

Those conflicting options must be discarded before Java starts. The check asserts
the actual Gradle/JVM paths and filesystem, not just environment-variable strings.

## Build and verify the debug APK

```sh
./scripts/android-gradle.sh --offline :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:verifyDebugApk
./scripts/android-gradle.sh --offline :app:assembleDebugAndroidTest
sha256sum android/app/build/outputs/apk/debug/app-debug.apk
```

APK: `android/app/build/outputs/apk/debug/app-debug.apk` (generated, ignored).
The app ID is `com.showmanager.photoframe`; launch component is
`com.showmanager.photoframe/.MainActivity`. Minimum API is 23; compile/target API is 36.

First launch opens native settings with the current Pi LAN URL prefilled. Open
page saves the URL. The base `/photoframe/` URL selects the temporary single-image
view; append `#demo` for the clock/brightness demo. Only that exact fragment is
allowed; queries, arbitrary fragments and other navigation paths remain blocked.
The fragment stays local to the WebView, so the existing Pi gateway needs no change.
Version 0.1.1+ is required for same-origin image loading; older wrapper CSP blocks
images even if the webpage allows them.

A persistent Settings button and Android Back open native settings. **Choose Android
Home app** opens the system Home selector; **Android settings / Wi-Fi** opens system
settings. Unavailable/blocked screens show a native error instead of crashing. These
controls are physical/native only, never webpage bridge capabilities. Exit app is
useful for a normal launch, but is **not** an escape from a selected default Home.
This is not device-owner kiosk mode.

Version 0.1.2 (code 3) also advertises Android HOME, separately from the normal
LAUNCHER entry. Select **Show Manager Frame** in Android's default Home settings
only after checking native recovery. `singleTask` keeps HOME delivery on the existing
Activity; pressing Home does not create another reader/retry owner or reload a healthy
page. Android starts the selected Home. Frameo remains installed and unchanged.
Sleep scheduling, updater/beta settings and root configuration are not managed by
this app.

**P200 limitation:** firmware `D101_P200_20260904` does not retain the chosen Home
across reboot. Its boot path adds the obsolete Frameo Home component
`net.frameo.frame/.ui.activities.AFirstScreen`, then rejects it as missing and
shows Android's Home chooser. HOME registration alone is therefore not a working
boot-start solution on this firmware. Keep Frameo and recovery access available;
do not disable updater packages blindly.

Version 0.1.3 (code 4) adds a small post-boot fallback for the P200's Android 6/API23:
a non-exported receiver accepts the protected system `BOOT_COMPLETED` broadcast
and explicitly opens the existing singleTask Activity once. It does not repair or
persist the Home choice, and has no background watchdog. The app must have been
opened once and must not be force-stopped or disabled. On this P200 the fallback
opens the wrapper despite the firmware's Home reset, without an ADB launch command
or the Pi schedule. Modern Android background Activity launch support is not promised.

Brightness can also be changed in native settings when the network/page is unavailable.
Only this window's brightness changes; leaving the app restores Android's normal
window behavior. Fullscreen and keep-awake apply while this app is foreground.

Native brightness messages are decoded as strict whole-input JSON (only the flat
string/number protocol object is accepted), then validated for shape and bounds.
Unknown fields, duplicate keys, unquoted literals and trailing garbage cannot
reach brightness persistence.

The app registers an exact-origin, main-frame-only brightness message handler
when the installed WebView advertises `WEB_MESSAGE_LISTENER`. Without that
feature the webpage shows native control unavailable; no unrestricted bridge fallback
is used. Native settings still provide brightness recovery.

Navigation is confined to the configured `/photoframe/` URL. Only its same-origin
time API and flat static assets (including the bundled image) are fetched. The
app's owned HTTP reader follows no redirects (including assets), bounds response
size/time, keeps normal HTTPS
certificate checks, supplies restrictive CSP and is cancelled on WebView replacement,
failure or destruction. An independent watchdog disconnects requests at the
8-second deadline, including trickling response headers. Platform resolver/cancellation
behavior still needs physical validation; it is not a process-level hard kill.
Failed pages are destroyed, not merely hidden, so their JavaScript cannot resume
or re-admit stale callbacks. Transient GET failures (DNS/connect/socket/deadline,
HTTP 500/502/503/504) retry unattended after 5, 10, 20, 40, then at most 60 seconds
between attempts, indefinitely while foreground. Errors and the next delay stay
visible; Retry page tries immediately. Success/manual load resets the backoff.
Invalid URLs, redirects, TLS/certificate rejection, malformed/truncated/oversized
responses, wrong content types and WebView/provider failures require native recovery;
they never automatically retry. The WebView's synthetic blocked-response 502 cannot
reclassify a native policy rejection. Existing time-poll failures still leave a
healthy page visible.

One main-thread Handler retry is cancelled on manual load, settings, pause, success
and destruction. Settings destroy the page; closing settings reloads it if needed
or resumes a pending retry. Pausing retains a healthy document but suspends its JS
and HTTP reads, cancelling in-flight reads; it resumes without reloading. Incomplete
loads are destroyed and restarted only on return. No retry/read churn runs behind
native settings or while paused. Automatic recovery only re-reads GET content: it
never replays brightness writes. File/content URLs, cookies, embedded frames, downloads
and arbitrary navigation are not supported. HTTP deliberately trusts the home LAN;
it cannot protect against network-injected content.

### Signing and updates

The debug signing key is generated at
`/mnt/HC_Volume_105934557/workspace/toolchains/android/android-user-home/debug.keystore`.
Keep it private and retain it outside Git; deleting it changes future signing
identity. `verifyDebugApk` runs the official SDK apksigner with minimum API 23 and
reports signature schemes plus the public signer certificate fingerprint.

Subsequent `adb install -r` updates require the same application ID and signing key;
increment `versionCode` for released updates. Android 6 needs v1 signing. Moving
from a debug key to a different release key normally requires uninstall/reinstall
on this frame, losing app preferences. Choose and back up a private release key
before long-term use; never commit keys or passwords. Debug APKs are for this
sideloaded demo, not Play distribution.

Installation/launch is a separate approved live operation. Copy the APK to the
Pi and verify its checksum there first. From the Pi, target only the frame:

```sh
adb -s 192.168.68.109:5555 install -r /path/on/pi/app-debug.apk
adb -s 192.168.68.109:5555 shell am start -n com.showmanager.photoframe/.MainActivity
```

Never restart shared ADB or operate the TV. Physical acceptance must check actual
backlight, settings/exit, fullscreen, URL/brightness persistence, relaunch and
network/TLS failure/retry on the P200's actual WebView. JVM tests and an APK build
do not establish those device behaviors. Webpage deployment is also separate:
the served page must include the brightness bridge UI for the webpage slider to work.

### Home/recovery physical acceptance and rollback

Installation, changing default Home and rebooting each require approved device
validation; a build alone proves none of them. On the P200:

- Before selecting Home, check Settings/Back, both Android-settings buttons, Wi-Fi
  recovery and the system Home selector. Confirm Frameo is still an available Home.
- Select Show Manager Frame as Home; press Home repeatedly on a healthy page and
  confirm it stays healthy without reloading. Verify URL/brightness persistence.
- With the endpoint or Wi-Fi temporarily unavailable, check the visible automatic
  retry, restore connectivity, and verify touch-free recovery. Repeat from an approved
  reboot/cold startup with the device's existing sleep schedule unchanged. Confirm
  the boot fallback opens the wrapper without ADB even if Home selection resets.
- Check a redirect, invalid content, invalid certificate and invalid URL remain visible
  without automatic retry. Check manual Retry and URL correction still work.
- Leave for Android settings during retry; confirm no background attempts and that
  recovery resumes on return. Recheck the native brightness bridge/backlight.

Rollback: use Settings → Choose Android Home app (or Android settings → Home/default
apps) and choose Frameo/the previous Home. Verify Home returns there before removing
or replacing this APK. Do not disable/uninstall Frameo or clear app data. Preserve the
signing key/preferences; installing an older version may require a separately approved
downgrade rather than uninstalling. Retain a known-good APK before rollout.
Choosing Frameo alone does not disable the wrapper's boot fallback; force-stop the
wrapper in Android settings to stop boot launch until it is opened again.

### Device-only failure-lifecycle regression

The SDK-framework instrumentation test uses only a loopback HTTP fixture. It
checks transient startup recovery, backoff reset/manual retry, timer cancellation
across settings/pause/destroy, healthy HOME delivery, permanent-policy classification
and stale callbacks after owner disposal. It temporarily changes the
wrapper's page URL and restores it in teardown; it does not change brightness.
It must be executed only during approved frame validation, with the normal app
installed, not as a build step. The test APK is
`android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk`.
After copying and verifying both APKs on the Pi:

```sh
adb -s 192.168.68.109:5555 install -r /path/on/pi/app-debug-androidTest.apk
adb -s 192.168.68.109:5555 shell am instrument -w \
  -e class com.showmanager.photoframe.PageFailureTest \
  com.showmanager.photoframe.test/android.test.InstrumentationTestRunner
```

`BootReceiverTest` uses the same framework runner with a capturing Context: it checks
boot dispatch, ignored inputs, launch rejection and manifest registration without
opening the Activity or writing preferences. Select that class instead for focused
receiver checks; it does not simulate actual system boot delivery.

Compiling these tests does not establish that they pass on the device. No emulator
or additional testing-library runtime is needed; they use the API23 framework runner.

## Pinned tools

Root: `/mnt/HC_Volume_105934557/workspace/toolchains/android` (not the system disk).

| Component | Version/location below root |
| --- | --- |
| Eclipse Temurin JDK | `17.0.21+9`, `jdks/jdk-17.0.21+9` |
| Official SDK command-line tools | `19.0`, `sdk/cmdline-tools/19.0` |
| SDK platform | API `36`, standard revision `2`, `sdk/platforms/android-36` |
| SDK build tools | `35.0.0`, `sdk/build-tools/35.0.0` |
| Gradle | `8.13`, checksum-pinned wrapper distribution |
| Android Gradle Plugin | `8.13.2` |

No Android Studio, emulator, NDK or host ADB installation is needed to build.
Application dependencies approved separately with this toolchain are AndroidX
WebKit `1.15.0` (API 23-compatible) and JUnit `4.13.2`; do not substitute the latest
WebKit release, whose minimum API can be newer than this frame.

## Installation procedure

Obtain approval for the exact archives/dependencies and SDK licence before running
installation commands. Existing/partial installations must be inspected, not
blindly overwritten. Keep downloads on the data volume too:

```sh
ROOT=/mnt/HC_Volume_105934557/workspace/toolchains/android
mkdir -p "$ROOT" "$ROOT/downloads" "$ROOT/tmp" "$ROOT/home" "$ROOT/jdks" \
  "$ROOT/sdk/cmdline-tools" "$ROOT/android-user-home" "$ROOT/gradle-user-home"
[ "$(stat -c %d "$ROOT")" != "$(stat -c %d /)" ] || exit 1
chmod 700 "$ROOT/home" "$ROOT/android-user-home" "$ROOT/gradle-user-home"

curl -fL 'https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21%2B9/OpenJDK17U-jdk_x64_linux_hotspot_17.0.21_9.tar.gz' \
  -o "$ROOT/downloads/temurin-17.0.21+9-linux-x64.tar.gz"
curl -fL https://dl.google.com/android/repository/commandlinetools-linux-13114758_latest.zip \
  -o "$ROOT/downloads/commandlinetools-linux-13114758_latest.zip"
curl -fL https://services.gradle.org/distributions/gradle-8.13-bin.zip \
  -o "$ROOT/downloads/gradle-8.13-bin.zip"
```

Verify before extraction (`sha256sum --check`):

```text
8b9b611d917e3dfd8419d3566b5949226f69b052fed7e109c1368add1dfe8711  temurin-17.0.21+9-linux-x64.tar.gz
7ec965280a073311c339e571cd5de778b9975026cfcbe79f2b1cdcb1e15317ee  commandlinetools-linux-13114758_latest.zip
20f1b1176237254a6fc204d8434196fa11a4cfb387567519c61556e8710aed78  gradle-8.13-bin.zip
```

The JDK hash comes from official Adoptium release metadata. The command-line tools
archive was checked against Google's official SDK repository checksum and size;
the SHA-256 above records those verified bytes. Gradle publishes distribution and
wrapper-JAR SHA-256 values at `services.gradle.org/distributions/`.

```sh
tar -xzf "$ROOT/downloads/temurin-17.0.21+9-linux-x64.tar.gz" -C "$ROOT/jdks" --no-same-owner
mkdir "$ROOT/tmp/cli19"
unzip -q "$ROOT/downloads/commandlinetools-linux-13114758_latest.zip" -d "$ROOT/tmp/cli19"
mv "$ROOT/tmp/cli19/cmdline-tools" "$ROOT/sdk/cmdline-tools/19.0"
rmdir "$ROOT/tmp/cli19"
unzip -q "$ROOT/downloads/gradle-8.13-bin.zip" -d "$ROOT"

# Scope all setup JVMs, including sdkmanager and wrapper bootstrap.
unset _JAVA_OPTIONS JDK_JAVA_OPTIONS JDK_JAVAC_OPTIONS JAVA_OPTS GRADLE_OPTS
unset ANDROID_SDK_HOME ANDROID_PREFS_ROOT
export JAVA_HOME="$ROOT/jdks/jdk-17.0.21+9"
export ANDROID_HOME="$ROOT/sdk" ANDROID_USER_HOME="$ROOT/android-user-home"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export GRADLE_USER_HOME="$ROOT/gradle-user-home" HOME="$ROOT/home" TMPDIR="$ROOT/tmp"
export TMP="$TMPDIR" TEMP="$TMPDIR" XDG_CACHE_HOME="$ROOT/cache"
export JAVA_TOOL_OPTIONS="-Djava.io.tmpdir=$TMPDIR -Duser.home=$HOME -XX:-UsePerfData"

# This explicitly accepts the approved android-sdk-license for these packages.
printf 'y\n' | "$ANDROID_HOME/cmdline-tools/19.0/bin/sdkmanager" --sdk_root="$ANDROID_HOME" \
  --channel=0 'platforms;android-36' 'build-tools;35.0.0'
```

Review [SDK terms](https://developer.android.com/studio/terms). Acceptance is
recorded in `sdk/licenses/android-sdk-license` (licence hash
`24333f8a63b6825ea9c5514f83c2829b004d1fee`); the installation receipt/log stays
under the toolchain root, not in Git. Do not run a blanket SDK update or accept
unrelated preview/emulator licences. Verify platform `Pkg.Revision=2` and build
tools `Pkg.Revision=35.0.0` in their `source.properties` files after installation.

Bootstrap the standard wrapper's runtime JAR from the verified Gradle distribution:

```sh
mkdir "$ROOT/wrapper-seed"
printf 'rootProject.name = "wrapper-seed"\n' > "$ROOT/wrapper-seed/settings.gradle"
"$ROOT/gradle-8.13/bin/gradle" --no-daemon --max-workers=2 -p "$ROOT/wrapper-seed" wrapper \
  --gradle-version 8.13 --distribution-type bin \
  --gradle-distribution-sha256-sum 20f1b1176237254a6fc204d8434196fa11a4cfb387567519c61556e8710aed78
```

The official generated `gradlew` script and wrapper properties are source-controlled.
The launcher copies the wrapper JAR into its ignored runtime location when missing,
then verifies SHA-256
`81a82aaea5abcc8ff68b3dfcb58b3c3c429378efd98e7433460610fecd7ae45f`
before every execution. This is an external binary dependency, not reviewed source;
its checksum matches Gradle's published `gradle-8.13-wrapper.jar.sha256`.

Rollback is removal of these user-owned tools after builds stop; no system settings
need restoring. Preserve signing keys before removing toolchain state. Build and
install are separate operations; do not automatically install or launch an APK.
