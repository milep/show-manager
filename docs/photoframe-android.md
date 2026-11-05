# Photoframe Android integration

The Android wrapper belongs in `android/` as an independent Gradle project in
this repository. See [Android build setup](../android/README.md) for pinned tools,
non-system-disk locations and commands. The browser page stays at `/photoframe/`; see
[LAN access](photoframe-lan.md) for the current trusted-LAN URL. That HTTP leg
trusts the home LAN and is not protected against network-injected content.

## Brightness bridge v1

The page expects an AndroidX WebKit `addWebMessageListener` object named
`ShowManagerFrame`. Messages and replies are JSON **strings**, not JavaScript
objects. Shared web validation lives in `shared/show-schema.ts`.

Page → native:

```json
{"version":1,"id":1,"type":"getBrightness"}
{"version":1,"id":2,"type":"setBrightness","percent":70}
```

Native → page (echo the request ID):

```json
{"version":1,"id":1,"type":"brightness","percent":70}
{"version":1,"id":2,"type":"error"}
```

IDs are positive safe integers, unique within the document across lifecycle
reconnections. Percent is an integer from 10 through 100; reject other values,
unknown fields and versions. The initial handshake returns the persisted setting.
A successful set reply reports the applied and retained value, not just receipt.
The webpage does not claim success before that reply. Native code owns persistence
and applies window brightness on the Android UI thread without changing system
brightness or requesting system-settings permission.

The page sends at most one request at a time. It waits three seconds for a reply,
disables controls after a failure, and does not replay uncertain brightness writes.
Reload or native settings provide recovery. Invalid/unrelated replies are ignored
until the deadline. Without a working bridge the clock still works, and brightness
is explicitly unavailable. Pagehide disposes the listener/timer; bfcache restoration
starts a new handshake.

## Native security requirements

- Feature-check `WEB_MESSAGE_LISTENER` on the actual WebView before registration.
  API 23 alone is not a substitute for this runtime check.
- Register only the exact configured scheme/host/port, never a wildcard origin.
- Reject every message unless `isMainFrame` is true and `sourceOrigin` matches.
  Origin-scoped listeners can also be injected into matching child frames.
- Admit top-level navigation only to the configured photoframe page, checking
  redirects and load callbacks too. Recreate the WebView when changing URL/trust.
- Block unexpected subresources, embedded frames, popups, external schemes and
  file/content access. The page's CSP forbids frames, plugins and foreign scripts.
- Never bypass TLS errors or fall back to an unrestricted JavaScript interface.
- A page-side bridge object check is usability only, not native authorization.

Native implementation: `android/app/`. Its plain-Java policy/protocol/HTTP-reader
checks run as Gradle unit tests; Activity/WebView integration and actual backlight
adjustment require physical acceptance. See the Android README for APK signing,
installation and the device checklist. Neither JVM tests nor a successful APK
build establish behavior on the P200.

## Android Home and offline startup

The wrapper (0.1.2+) can be chosen as Android's default Home while keeping its normal
launcher entry. It uses one `singleTask` Activity. Version 0.1.3 adds a non-exported
receiver for protected system `BOOT_COMPLETED`, explicitly opening that Activity
once on the P200's Android 6/API23. This is a post-boot launch fallback, not a Home
default repair or a background watchdog. The app must have been opened once and
must not be force-stopped or disabled; modern Android background launch support is
not promised.

Native Settings/Back expose **Choose Android Home app** and **Android settings /
Wi-Fi**, including when the page is unavailable; Exit alone is not Home recovery.
The webpage cannot invoke these controls. Frameo, the device's sleep schedule,
updater settings and root state are left untouched.

Only transient safe GET read failures automatically retry: known network failures,
the owned HTTP deadline and HTTP 500/502/503/504. Backoff is 5/10/20/40/60 seconds,
capped at 60 and continuing while foreground; success or manual load resets it.
Native errors remain visible. URL/navigation/redirect/content/TLS rejection and
WebView/provider failure require manual recovery and never become automatic retries
because of a synthetic WebView error callback. No brightness write is replayed.
Settings/pause cancel retries and HTTP activity; a healthy paused document resumes
without reload. Stale owners cannot restore a failed page or alter the current timer.

See the [Android README](../android/README.md#homerecovery-physical-acceptance-and-rollback)
for default-Home selection, physical offline-start acceptance and rollback to Frameo.
Building the APK or compiling instrumentation does not prove default selection,
boot behavior or on-device recovery. The current P200 firmware clears the Home
choice at boot, so persistent HOME selection is unreliable. The explicit post-boot
launch opens the wrapper on this P200 independently of that choice, network ADB and
the Pi schedule; see the README's P200 limitation and recovery steps.
