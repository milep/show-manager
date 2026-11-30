# Android wrapper

- Follow root AGENTS.md and docs/photoframe-android.md. Keep Android sources here;
  shared webpage behavior stays in web/ and shared/.
- Use Java and standard Android views; keep native capabilities minimal.
- API 23 is the runtime floor. Check WebView features independently of API level.
- Run Gradle from the repo root with `./scripts/android-gradle.sh ...`.
  This keeps Java/SDK caches, temporary files and signing state on the data volume.
  Do not run bare Gradle/gradlew with host defaults or install/update SDK packages
  as an implicit build action.
- Read README.md here for approved versions, setup, licence and wrapper checksums.
- Native URL/bridge parsing needs strict validation and focused negative tests.
  Never bypass TLS errors or fall back to an unrestricted JavaScript interface.
- No device commands in unit tests. Pi/ADB installation, launch and physical checks
  require applicable live-operation approval and the explicit frame serial
  `192.168.68.109:5555`; never restart shared ADB or touch the TV.
- Keep APKs, build outputs, wrapper runtime JAR, caches and signing keys out of Git.
  Preserve signing identity for updates. Follow root's risk-based review policy;
  native URL/bridge, lifecycle and device-ownership changes require independent review.
  APK-only packaging of unchanged reviewed source does not require another review.
