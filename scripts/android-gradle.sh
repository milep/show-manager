#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
toolchain=/mnt/HC_Volume_105934557/workspace/toolchains/android

if [[ ! -d "$toolchain" || $(stat -c %d "$toolchain") == $(stat -c %d /) ]]; then
  echo "Android toolchain must be installed on the non-system mounted volume." >&2
  exit 1
fi

# Java reads several option variables after the wrapper's own JVM arguments.
# Do not allow inherited options to redirect homes/temp or re-enable /tmp perfdata.
unset _JAVA_OPTIONS JDK_JAVA_OPTIONS JDK_JAVAC_OPTIONS JAVA_OPTS GRADLE_OPTS
unset ANDROID_SDK_HOME ANDROID_PREFS_ROOT

export JAVA_HOME="$toolchain/jdks/jdk-17.0.21+9"
export ANDROID_HOME="$toolchain/sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export ANDROID_USER_HOME="$toolchain/android-user-home"
export GRADLE_USER_HOME="$toolchain/gradle-user-home"
export HOME="$toolchain/home"
export TMPDIR="$toolchain/tmp"
export TMP="$TMPDIR" TEMP="$TMPDIR"
export XDG_CACHE_HOME="$toolchain/cache"
export JAVA_TOOL_OPTIONS="-Djava.io.tmpdir=$TMPDIR -Duser.home=$HOME -XX:-UsePerfData"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/cmdline-tools/19.0/bin:$PATH"

if [[ ! -x "$JAVA_HOME/bin/java" || ! -f "$ANDROID_HOME/platforms/android-36/android.jar" ||
      ! -x "$ANDROID_HOME/build-tools/35.0.0/aapt2" ]]; then
  echo "Missing approved Android toolchain. Follow android/README.md; no packages were installed." >&2
  exit 1
fi

# The wrapper JAR is an approved, checksum-verified runtime dependency, not source.
wrapper_jar="$repo_root/android/gradle/wrapper/gradle-wrapper.jar"
if [[ ! -e "$wrapper_jar" ]]; then
  install -m 0644 "$toolchain/wrapper-seed/gradle/wrapper/gradle-wrapper.jar" "$wrapper_jar"
fi
printf '%s  %s\n' \
  '81a82aaea5abcc8ff68b3dfcb58b3c3c429378efd98e7433460610fecd7ae45f' \
  "$wrapper_jar" | sha256sum --check --status || {
    echo "Gradle 8.13 wrapper JAR checksum mismatch; refusing execution." >&2
    exit 1
  }

exec "$repo_root/android/gradlew" --no-daemon --max-workers=2 -p "$repo_root/android" "$@"
