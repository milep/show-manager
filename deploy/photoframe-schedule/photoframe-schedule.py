#!/usr/bin/env python3
"""Keep the P200 on Show Manager 07:00–23:00 Europe/Helsinki."""
from datetime import datetime, timezone
import re
import subprocess
import sys
import time
from zoneinfo import ZoneInfo

FRAME = "192.168.68.129:5555"
APP = "com.showmanager.photoframe"
COMPONENT = APP + "/.MainActivity"
HELSINKI = ZoneInfo("Europe/Helsinki")


def daytime(now):
    return 7 <= now.astimezone(HELSINKI).hour < 23


def adb(*args):
    # An explicit server host prevents adb from starting/restarting the shared
    # daemon inside this short-lived service's control group.
    result = subprocess.run(
        ["/usr/bin/adb", "-H", "127.0.0.1", "-P", "5037", "-s", FRAME, *args],
        capture_output=True, text=True, check=True, timeout=10,
    )
    diagnostics = result.stdout + "\n" + result.stderr
    if "Error:" in diagnostics or "Error type" in diagnostics:
        raise RuntimeError("ADB command reported an error")
    return result.stdout.strip()


def connected():
    try:
        if adb("get-state") == "device":
            return
    except subprocess.CalledProcessError:
        pass
    # Reconnect only this known Wi-Fi target, never scan or restart shared ADB.
    adb("connect", FRAME)
    if adb("get-state") != "device":
        raise RuntimeError("Photoframe ADB is unavailable or unauthorized")


def foreground():
    output = adb("shell", "dumpsys", "window", "windows")
    match = re.search(r"mCurrentFocus=Window\{[^}]*\bu\d+\s+([^\s/}]+)/", output)
    if match:
        return match.group(1)
    if "mCurrentFocus=null" in output:
        return None
    raise RuntimeError("Cannot determine photoframe foreground app")


def power_state():
    power = adb("shell", "dumpsys", "power")
    wake = re.search(r"\bmWakefulness=(Awake|Asleep|Dozing|Dreaming)\b", power)
    display = re.search(r"Display Power: state=(ON|OFF|DOZE)\b", power)
    if not wake or not display:
        raise RuntimeError("Cannot determine photoframe power state")
    return wake.group(1), display.group(1)


def reconcile(now=None):
    connected()
    wake, display = power_state()
    awake = wake == "Awake" and display == "ON"
    if not daytime(now or datetime.now(timezone.utc)):
        if wake != "Asleep" or display != "OFF":
            adb("shell", "input", "keyevent", "KEYCODE_SLEEP")
            time.sleep(1)
            if power_state() != ("Asleep", "OFF"):
                raise RuntimeError("Photoframe did not sleep")
            print("Helsinki night: sleep verified", flush=True)
        else:
            print("Helsinki night: already asleep", flush=True)
        return

    if not awake:
        adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
        time.sleep(1)
    if not awake or foreground() != APP:
        # Fresh page on morning wake/foreground recovery; preserve app preferences.
        adb("shell", "am", "force-stop", APP)
        adb("shell", "am", "start", "-W", "-n", COMPONENT)
        if foreground() != APP or power_state() != ("Awake", "ON"):
            raise RuntimeError("Show Manager did not become the awake foreground app")
        print("Helsinki day: woke/launched Show Manager", flush=True)
    else:
        print("Helsinki day: already awake on Show Manager", flush=True)


if __name__ == "__main__":
    try:
        reconcile()
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        print("Photoframe schedule failed: " + str(error), file=sys.stderr, flush=True)
        sys.exit(1)
