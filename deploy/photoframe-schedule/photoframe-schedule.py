#!/usr/bin/env python3
"""Control Pi and P200 displays without stopping Pi playback."""
from datetime import datetime, timezone
from contextlib import redirect_stdout
import argparse
import fcntl
import json
import os
from pathlib import Path
import signal
import tempfile
import re
import subprocess
import sys
import time
from zoneinfo import ZoneInfo

FRAME = "192.168.68.109:5555"
APP = "com.showmanager.photoframe"
COMPONENT = APP + "/.MainActivity"
HELSINKI = ZoneInfo("Europe/Helsinki")
STATE_ROOT = Path("/var/lib/show-manager-displays")
BACKLIGHT_ROOT = Path("/sys/class/backlight")
BACKLIGHT_NAMES = ("10-0045", "panel_backlight@1")
DEADLINE = None
ERRORS = (OSError, ValueError, RuntimeError, subprocess.SubprocessError)


def daytime(now):
    return 7 <= now.astimezone(HELSINKI).hour < 23


def adb(*args):
    # An explicit server host prevents adb from starting/restarting the shared
    # daemon inside this short-lived service's control group.
    remaining = 10 if DEADLINE is None else min(10, DEADLINE - time.monotonic())
    if remaining <= 0:
        raise TimeoutError("Display command deadline exceeded")
    result = subprocess.run(
        ["/usr/bin/adb", "-H", "127.0.0.1", "-P", "5037", "-s", FRAME, *args],
        capture_output=True, text=True, check=True, timeout=remaining,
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


def reconcile(now=None, allow_awake=True):
    connected()
    wake, display = power_state()
    awake = wake == "Awake" and display == "ON"
    if not allow_awake or not daytime(now or datetime.now(timezone.utc)):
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


def read_int(path):
    value = int(path.read_text().strip())
    if value < 0:
        raise ValueError("Negative backlight value")
    return value


def read_state():
    try:
        state = json.loads((STATE_ROOT / "intent.json").read_text())
    except FileNotFoundError:
        # Preserve the existing timer's behavior before the first manual command.
        return {"version": 1, "desired": "resumed", "frameSchedule": "enabled", "restoreBrightness": None}
    fields = {"version", "desired", "frameSchedule", "restoreBrightness"}
    if (not isinstance(state, dict) or set(state) not in (fields, fields | {"piScheduledOff"})
            or type(state.get("piScheduledOff", False)) is not bool
            or type(state["version"]) is not int or state["version"] != 1
            or state["desired"] not in ("off", "resumed")
            or state["frameSchedule"] not in ("enabled", "held")
            or (state["desired"] == "off" and state["frameSchedule"] != "held")
            or (state["restoreBrightness"] is not None and
                (type(state["restoreBrightness"]) is not int or state["restoreBrightness"] <= 0))):
        raise ValueError("Invalid persisted display intent; repair it before controlling displays")
    return state


def save_state(state):
    # Intent and restore brightness must survive before any hardware write.
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", dir=STATE_ROOT, prefix=".intent-", delete=False) as stream:
            temporary = stream.name
            json.dump(state, stream)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, STATE_ROOT / "intent.json")
        directory = os.open(STATE_ROOT, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if temporary and os.path.exists(temporary):
            os.unlink(temporary)


def find_backlight():
    matches = [BACKLIGHT_ROOT / name for name in BACKLIGHT_NAMES if (BACKLIGHT_ROOT / name).is_dir()]
    if len(matches) != 1:
        raise RuntimeError("Expected exactly one supported Pi touchscreen backlight")
    return matches[0]


def backlight_values(backlight):
    maximum = read_int(backlight / "max_brightness")
    brightness = read_int(backlight / "brightness")
    actual = read_int(backlight / "actual_brightness")
    if maximum <= 0 or max(brightness, actual) > maximum:
        raise ValueError("Invalid backlight values")
    return brightness, actual, maximum


def change_backlight(action, state):
    backlight = find_backlight()
    brightness, _, maximum = backlight_values(backlight)
    if action == "off":
        if brightness > 0:
            state["restoreBrightness"] = brightness
            save_state(state)
        target = 0
    elif brightness > 0:
        target = brightness
    else:
        target = restore_target(state, maximum)
    set_backlight(backlight, brightness, target)


def restore_target(state, maximum):
    target = state["restoreBrightness"]
    if target is None or target > maximum:
        raise RuntimeError("No valid prior positive Pi brightness; restore brightness manually before using Resume")
    return target


def set_backlight(backlight, brightness, target):
    if brightness != target:
        (backlight / "brightness").write_text(str(target))
    brightness, actual, _ = backlight_values(backlight)
    if brightness != target or actual != target:
        raise RuntimeError("Pi brightness write not verified by actual_brightness")


def reconcile_pi_schedule(state, now):
    if state["desired"] == "off":
        return
    scheduled_off = state.get("piScheduledOff", False)
    day = daytime(now or datetime.now(timezone.utc))
    if day and not scheduled_off:
        return

    backlight = find_backlight()
    brightness, _, maximum = backlight_values(backlight)
    if day:
        set_backlight(backlight, brightness, restore_target(state, maximum))
        del state["piScheduledOff"]
        save_state(state)
        print("Helsinki day: Pi backlight restored", flush=True)
        return

    if not scheduled_off:
        if brightness == 0:
            # Someone else requested darkness. Verify it without taking ownership.
            set_backlight(backlight, brightness, 0)
            return
        state["restoreBrightness"] = brightness
        save_state(state)
    set_backlight(backlight, brightness, 0)
    # Claim the morning restore only after the hardware confirms darkness.
    if not scheduled_off:
        state["piScheduledOff"] = True
        save_state(state)
    print("Helsinki night: Pi backlight off", flush=True)


def snapshot(state, now, errors=None, error=None):
    now = now or datetime.now(timezone.utc)
    errors = errors or {}
    desired = state["desired"] if state else "unknown"
    pi_desired = "unknown" if not state else "off" if desired == "off" or state.get("piScheduledOff") else "on"
    frame_desired = "unknown" if not state else "off" if desired == "off" or not daytime(now) else "on"
    pi = {"desired": pi_desired, "observed": "unknown", "brightness": None,
          "actualBrightness": None, "restoreBrightness": state["restoreBrightness"] if state else None,
          "error": errors.get("pi")}
    frame = {"desired": frame_desired, "observed": "unknown", "error": errors.get("frame")}
    try:
        brightness, actual, _ = backlight_values(find_backlight())
        pi.update(brightness=brightness, actualBrightness=actual)
        if brightness == 0 and actual == 0:
            pi["observed"] = "off"
        elif brightness > 0 and actual > 0:
            pi["observed"] = "on"
    except ERRORS as failure:
        pi["error"] = pi["error"] or str(failure)
    try:
        # Status never reconnects, wakes, launches, or changes saved state.
        if adb("get-state") != "device":
            raise RuntimeError("Photoframe ADB unavailable; status does not reconnect")
        power = power_state()
        if power == ("Awake", "ON"):
            frame["observed"] = "on"
        elif power == ("Asleep", "OFF"):
            frame["observed"] = "off"
    except ERRORS as failure:
        frame["error"] = frame["error"] or str(failure)
    return {"version": 1, "desired": desired,
            "frameSchedule": state["frameSchedule"] if state else "unknown",
            "daytime": daytime(now), "checkedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "pi": pi, "frame": frame, "error": error}


def unavailable(now, error):
    now = now or datetime.now(timezone.utc)
    device = {"desired": "unknown", "observed": "unknown", "error": error}
    return {"version": 1, "desired": "unknown", "frameSchedule": "unknown", "daytime": daytime(now),
            "checkedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "pi": {**device, "brightness": None, "actualBrightness": None, "restoreBrightness": None},
            "frame": device, "error": error}


def execute(action=None, now=None):
    automatic = action in (None, "pi-schedule")
    try:
        # Provision once during installation; even status opens an EXISTING file read-only.
        # Never replace/unlink this inode: SSH commands and the timer share its flock.
        with (STATE_ROOT / "control.lock").open("r") as lock:
            mode = fcntl.LOCK_SH if action == "status" else fcntl.LOCK_EX
            # The Pi boundary timer waits for the frame tick or manual command.
            # systemd bounds that wait; those other callers still fail if busy.
            fcntl.flock(lock, mode if action == "pi-schedule" else mode | fcntl.LOCK_NB)
            try:
                state = read_state()
            except ERRORS as failure:
                if automatic:
                    raise
                return snapshot(None, now, error=str(failure))
            if action is None:
                if state["frameSchedule"] == "held":
                    print("Manual display hold: schedule unchanged", flush=True)
                else:
                    reconcile(now)
                return
            if action == "pi-schedule":
                reconcile_pi_schedule(state, now)
                return
            if action == "status":
                return snapshot(state, now)
            if action == "off":
                state.pop("piScheduledOff", None)
            state.update(desired="off" if action == "off" else "resumed", frameSchedule="held")
            save_state(state)
            errors = {}
            state_error = None
            try:
                change_backlight(action, state)
                if action == "resume" and state.get("piScheduledOff"):
                    resumed = dict(state)
                    del resumed["piScheduledOff"]
                    try:
                        save_state(resumed)
                    except ERRORS:
                        try:
                            state = read_state()
                        except ERRORS as failure:
                            state_error = str(failure)
                        raise
                    state = resumed
            except ERRORS as failure:
                errors["pi"] = str(failure)
            try:
                with redirect_stdout(sys.stderr):
                    reconcile(now, allow_awake=action == "resume")
                if action == "resume" and state_error is None:
                    state["frameSchedule"] = "enabled"
                    save_state(state)
            except ERRORS as failure:
                errors["frame"] = str(failure)
                # Failed frame effects retain the initial persisted hold. A failed
                # enabling save may already have replaced the file: re-read intent
                # rather than falsely promising that the timer is still held.
                if state_error is None:
                    try:
                        state = read_state()
                    except ERRORS as state_failure:
                        state_error = str(state_failure)
            return snapshot(state if state_error is None else None, now, errors, error=state_error)
    except ERRORS as failure:
        if automatic:
            raise
        return unavailable(now, str(failure))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", nargs="?", choices=("off", "resume", "status", "pi-schedule"))
    args = parser.parse_args()
    DEADLINE = time.monotonic() + 45
    # A lost SSH connection is uncertain, not cancellation/rollback. Finish within
    # the deadline, keep the shared lock, and never replay a manual command.
    ssh_command = args.action in ("off", "resume", "status")
    if ssh_command:
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
    try:
        result = execute(args.action)
        if ssh_command:
            print(json.dumps(result), flush=True)
    except ERRORS as error:
        print("Display schedule failed: " + str(error), file=sys.stderr, flush=True)
        sys.exit(1)
