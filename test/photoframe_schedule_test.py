"""Pure clock and mocked ADB checks; never touches a device."""
from datetime import datetime
import importlib.util
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("schedule", Path(__file__).parents[1] / "deploy/photoframe-schedule/photoframe-schedule.py")
schedule = importlib.util.module_from_spec(spec)
spec.loader.exec_module(schedule)
DAY = datetime.fromisoformat("2026-11-01T10:00:00+02:00")
NIGHT = datetime.fromisoformat("2026-11-01T23:00:00+02:00")
AWAKE = "mWakefulness=Awake\nDisplay Power: state=ON"
ASLEEP = "mWakefulness=Asleep\nDisplay Power: state=OFF"


def focused(package):
    return "mCurrentFocus=Window{abc u0 " + package + "/.MainActivity}"


class ScheduleTest(unittest.TestCase):
    def run_schedule(self, now, power, focus):
        def command(*args):
            nonlocal power
            if args == ("shell", "input", "keyevent", "KEYCODE_WAKEUP"): power = AWAKE
            if args == ("shell", "input", "keyevent", "KEYCODE_SLEEP"): power = ASLEEP
            if args == ("get-state",):
                return "device"
            if args == ("shell", "dumpsys", "power"):
                return power
            if args == ("shell", "dumpsys", "window", "windows"):
                return focused(focus)
            return "Status: ok"
        with patch.object(schedule, "adb", side_effect=command) as adb, patch.object(schedule.time, "sleep"):
            schedule.reconcile(now)
            return [call.args for call in adb.call_args_list]

    def test_boundaries_follow_helsinki_not_host_timezone(self):
        for instant, expected in [
            ("2026-01-15T04:59:59+00:00", False),
            ("2026-01-15T05:00:00+00:00", True),
            ("2026-01-15T20:59:59+00:00", True),
            ("2026-01-15T21:00:00+00:00", False),
            ("2026-07-15T03:59:59+00:00", False),
            ("2026-07-15T04:00:00+00:00", True),
            ("2026-07-15T19:59:59+00:00", True),
            ("2026-07-15T20:00:00+00:00", False),
            ("2026-03-29T03:59:59+00:00", False),
            ("2026-03-29T04:00:00+00:00", True),
            ("2026-10-25T04:59:59+00:00", False),
            ("2026-10-25T05:00:00+00:00", True),
        ]:
            self.assertEqual(schedule.daytime(datetime.fromisoformat(instant)), expected, instant)

    def test_day_wakes_and_restarts_only_our_app_with_preferences_intact(self):
        calls = self.run_schedule(DAY, ASLEEP, schedule.APP)
        self.assertIn(("shell", "input", "keyevent", "KEYCODE_WAKEUP"), calls)
        self.assertIn(("shell", "am", "force-stop", schedule.APP), calls)
        self.assertIn(("shell", "am", "start", "-W", "-n", schedule.COMPONENT), calls)
        self.assertNotIn(("shell", "input", "keyevent", "KEYCODE_SLEEP"), calls)

    def test_awake_app_is_left_alone_including_native_settings(self):
        calls = self.run_schedule(DAY, AWAKE, schedule.APP)
        self.assertEqual(len(calls), 3)

    def test_frameo_is_replaced_without_disabling_or_stopping_frameo(self):
        focuses = iter(["net.frameo.frame", schedule.APP])
        def command(*args):
            if args == ("get-state",): return "device"
            if args == ("shell", "dumpsys", "power"): return AWAKE
            if args == ("shell", "dumpsys", "window", "windows"): return focused(next(focuses))
            return "Status: ok"
        with patch.object(schedule, "adb", side_effect=command) as adb:
            schedule.reconcile(DAY)
            calls = [call.args for call in adb.call_args_list]
        self.assertIn(("shell", "am", "force-stop", schedule.APP), calls)
        self.assertFalse(any("disable" in call or "net.frameo.frame" in call for call in calls))

    def test_night_sleeps_once_and_does_not_launch_or_toggle(self):
        calls = self.run_schedule(NIGHT, AWAKE, schedule.APP)
        self.assertIn(("shell", "input", "keyevent", "KEYCODE_SLEEP"), calls)
        self.assertEqual(calls[-1], ("shell", "dumpsys", "power"))
        self.assertEqual(len(calls), 4)
        self.assertEqual(len(self.run_schedule(NIGHT, ASLEEP, "net.frameo.frame")), 2)

    def test_sleep_is_not_reported_successful_without_observed_power_change(self):
        with patch.object(schedule, "adb", side_effect=["device", AWAKE, "", AWAKE]) as adb, patch.object(schedule.time, "sleep"):
            with self.assertRaisesRegex(RuntimeError, "did not sleep"): schedule.reconcile(NIGHT)
        self.assertEqual(sum(call.args[-1] == "KEYCODE_SLEEP" for call in adb.call_args_list), 1)

    def test_zero_exit_adb_launch_errors_are_rejected(self):
        with patch.object(schedule.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "Error type 3", "")):
            with self.assertRaises(RuntimeError): schedule.adb("shell", "am", "start", "-W", "-n", schedule.COMPONENT)

    def test_zero_exit_adb_stderr_errors_are_rejected(self):
        with patch.object(schedule.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "", "Error: force-stop failed")):
            with self.assertRaises(RuntimeError): schedule.adb("shell", "am", "force-stop", schedule.APP)

    def test_unknown_power_state_causes_no_device_writes(self):
        with patch.object(schedule, "adb", side_effect=["device", "unexpected"]) as adb:
            with self.assertRaises(RuntimeError): schedule.reconcile(DAY)
        self.assertEqual(adb.call_count, 2)

    def test_offline_device_is_connected_by_exact_serial_without_starting_a_server(self):
        with patch.object(schedule, "adb", side_effect=[
            subprocess.CalledProcessError(1, ["adb"]), "connected", "device",
        ]) as adb:
            schedule.connected()
        self.assertEqual([call.args for call in adb.call_args_list],
                         [("get-state",), ("connect", schedule.FRAME), ("get-state",)])

    def test_unauthorized_device_fails_before_shell_actions(self):
        with patch.object(schedule, "adb", side_effect=["unauthorized", "connected", "unauthorized"]) as adb:
            with self.assertRaises(RuntimeError): schedule.reconcile(DAY)
        self.assertFalse(any(call.args[0] == "shell" for call in adb.call_args_list))

    def test_adb_always_selects_existing_server_and_exact_frame(self):
        with patch.object(schedule.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "device\n", "")) as run:
            self.assertEqual(schedule.adb("get-state"), "device")
        run.assert_called_once_with(
            ["/usr/bin/adb", "-H", "127.0.0.1", "-P", "5037", "-s", "192.168.68.129:5555", "get-state"],
            capture_output=True, text=True, check=True, timeout=10)

    def test_failed_launch_is_not_replayed_inside_one_run(self):
        def command(*args):
            if args == ("get-state",): return "device"
            if args == ("shell", "dumpsys", "power"): return ASLEEP
            if args[:3] == ("shell", "am", "start"):
                raise subprocess.TimeoutExpired("adb", 10)
            return "Status: ok"
        with patch.object(schedule, "adb", side_effect=command) as adb, patch.object(schedule.time, "sleep"):
            with self.assertRaises(subprocess.TimeoutExpired): schedule.reconcile(DAY)
            self.assertEqual(sum(call.args[:3] == ("shell", "am", "start") for call in adb.call_args_list), 1)


if __name__ == "__main__":
    unittest.main()
