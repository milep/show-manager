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
