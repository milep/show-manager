"""Pure clock and mocked ADB checks; never touches a device."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import fcntl
import json
import tempfile
import importlib.util
from pathlib import Path
import subprocess
from threading import Event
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
            ["/usr/bin/adb", "-H", "127.0.0.1", "-P", "5037", "-s", "192.168.68.109:5555", "get-state"],
            capture_output=True, text=True, check=True, timeout=10)

    def test_adb_deadline_caps_each_child_and_expiry_prevents_new_commands(self):
        with patch.object(schedule, "DEADLINE", 103), patch.object(schedule.time, "monotonic", return_value=100), \
                patch.object(schedule.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "device", "")) as run:
            schedule.adb("get-state")
            self.assertEqual(run.call_args.kwargs["timeout"], 3)
        with patch.object(schedule, "DEADLINE", 100), patch.object(schedule.time, "monotonic", return_value=100), \
                patch.object(schedule.subprocess, "run") as run:
            with self.assertRaises(TimeoutError): schedule.adb("get-state")
            run.assert_not_called()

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


class DisplayControlsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.state = root / "state"
        self.state.mkdir()
        (self.state / "control.lock").touch(mode=0o600)
        self.backlights = root / "backlight"
        self.light = self.backlights / "10-0045"
        self.light.mkdir(parents=True)
        (self.light / "brightness").write_text("31")
        (self.light / "max_brightness").write_text("31")
        (self.light / "actual_brightness").symlink_to("brightness")
        self.power = AWAKE
        self.calls = []
        self.fail_sleep = False
        self.fail_wake = False
        for name, value in [("STATE_ROOT", self.state), ("BACKLIGHT_ROOT", self.backlights), ("DEADLINE", None)]:
            patcher = patch.object(schedule, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = patch.object(schedule, "adb", side_effect=self.adb)
        patcher.start()
        self.addCleanup(patcher.stop)
        patcher = patch.object(schedule.time, "sleep")
        patcher.start()
        self.addCleanup(patcher.stop)
        patcher = patch.object(schedule.subprocess, "run", side_effect=AssertionError("Unexpected subprocess/player effect"))
        patcher.start()
        self.addCleanup(patcher.stop)

    def adb(self, *args):
        self.calls.append(args)
        if args == ("get-state",): return "device"
        if args == ("shell", "dumpsys", "power"): return self.power
        if args == ("shell", "dumpsys", "window", "windows"): return focused(schedule.APP)
        if args == ("shell", "input", "keyevent", "KEYCODE_SLEEP"):
            if self.fail_sleep: raise subprocess.TimeoutExpired("synthetic adb", 10)
            self.power = ASLEEP
            return ""
        if args == ("shell", "input", "keyevent", "KEYCODE_WAKEUP"):
            if self.fail_wake: raise subprocess.TimeoutExpired("synthetic adb", 10)
            self.power = AWAKE
            return ""
        if args in [("shell", "am", "force-stop", schedule.APP),
                    ("shell", "am", "start", "-W", "-n", schedule.COMPONENT)]: return "Status: ok"
        self.fail("Unexpected device/player effect: " + repr(args))

    def intent(self):
        return json.loads((self.state / "intent.json").read_text())

    def test_manual_controls_work_with_the_rebuilt_pis_backlight_name(self):
        self.light.rename(self.backlights / "panel_backlight@1")
        self.assertEqual(schedule.execute("off", DAY)["pi"]["observed"], "off")
        self.assertEqual(schedule.execute("resume", NIGHT)["pi"]["brightness"], 31)

    def test_ambiguous_backlights_fail_closed(self):
        (self.backlights / "panel_backlight@1").mkdir()
        self.assertIsNotNone(schedule.execute("off", DAY)["pi"]["error"])
        self.assertEqual((self.light / "brightness").read_text(), "31")

    def test_pi_schedule_saves_brightness_and_restores_it_without_contacting_frame(self):
        (self.light / "brightness").write_text("17")
        schedule.execute("pi-schedule", NIGHT)
        self.assertEqual(self.calls, [])
        self.assertEqual((self.light / "brightness").read_text(), "0")
        self.assertEqual(self.intent()["restoreBrightness"], 17)
        self.assertEqual(self.intent()["frameSchedule"], "enabled")
        self.assertEqual(schedule.execute("status", NIGHT)["pi"]["desired"], "off")
        self.calls.clear()
        # Boot firmware may restore its default brightness overnight.
        (self.light / "brightness").write_text("31")
        schedule.execute("pi-schedule", NIGHT)
        self.assertEqual(self.intent()["restoreBrightness"], 17)
        schedule.execute("pi-schedule", DAY)
        self.assertEqual((self.light / "brightness").read_text(), "17")
        self.assertEqual(self.calls, [])
        self.assertEqual(schedule.execute("status", DAY)["pi"]["desired"], "on")

    def test_pi_schedule_does_not_override_manual_off_or_claim_an_already_dark_display(self):
        (self.light / "brightness").write_text("0")
        schedule.execute("pi-schedule", NIGHT)
        schedule.execute("pi-schedule", DAY)
        self.assertFalse((self.state / "intent.json").exists())
        (self.light / "brightness").write_text("17")
        schedule.execute("off", DAY)
        self.calls.clear()
        schedule.execute("pi-schedule", DAY)
        self.assertEqual((self.light / "brightness").read_text(), "0")
        self.assertEqual(self.intent()["frameSchedule"], "held")
        self.assertEqual(self.calls, [])

    def test_failed_pi_night_write_does_not_make_timer_wake_an_externally_darkened_display(self):
        brightness = self.light / "brightness"
        brightness.write_text("17")
        with patch.object(schedule, "set_backlight", side_effect=OSError("synthetic write denied")):
            with self.assertRaises(OSError): schedule.execute("pi-schedule", NIGHT)
        self.assertEqual(brightness.read_text(), "17")
        brightness.write_text("0")
        schedule.execute("pi-schedule", DAY)
        self.assertEqual(brightness.read_text(), "0")
        self.assertEqual(self.calls, [])

    def test_pi_timer_does_not_claim_darkness_during_an_external_transition(self):
        brightness = self.light / "brightness"
        brightness.write_text("17")
        schedule.execute("off", DAY)
        schedule.execute("resume", DAY)
        self.calls.clear()
        brightness.write_text("0")
        with patch.object(schedule, "backlight_values", side_effect=[(0, 17, 31), (0, 0, 31)]):
            schedule.execute("pi-schedule", NIGHT)
        schedule.execute("pi-schedule", DAY)
        self.assertEqual(brightness.read_text(), "0")
        self.assertEqual(self.calls, [])

    def test_manual_resume_does_not_resave_stale_state_after_marker_clear(self):
        schedule.execute("pi-schedule", NIGHT)
        self.power = ASLEEP
        save = schedule.save_state
        read = schedule.read_state
        replaced = False

        def fail_after_replace(state):
            nonlocal replaced
            save(state)
            if "piScheduledOff" not in state and not replaced:
                replaced = True
                raise OSError("synthetic directory sync failure")

        def read_with_error():
            if replaced:
                raise OSError("synthetic re-read failure")
            return read()

        with patch.object(schedule, "save_state", side_effect=fail_after_replace), patch.object(schedule, "read_state", side_effect=read_with_error):
            result = schedule.execute("resume", DAY)
        self.assertEqual(result["pi"]["observed"], "on")
        self.assertEqual(result["desired"], "unknown")
        self.assertNotIn("piScheduledOff", self.intent())
        self.assertEqual(self.intent()["frameSchedule"], "held")
        self.assertIn(("shell", "input", "keyevent", "KEYCODE_WAKEUP"), self.calls)

    def test_failure_to_save_verified_darkness_leaves_manual_recovery(self):
        brightness = self.light / "brightness"
        brightness.write_text("17")
        save = schedule.save_state

        def fail_to_save_marker(state):
            if state.get("piScheduledOff"):
                raise OSError("synthetic disk failure")
            save(state)

        with patch.object(schedule, "save_state", side_effect=fail_to_save_marker):
            with self.assertRaises(OSError): schedule.execute("pi-schedule", NIGHT)
        self.assertEqual(brightness.read_text(), "0")
        self.assertEqual(self.intent()["restoreBrightness"], 17)
        schedule.execute("pi-schedule", DAY)
        self.assertEqual(brightness.read_text(), "0")
        self.assertEqual(self.calls, [])
        self.assertEqual(schedule.execute("resume", DAY)["pi"]["brightness"], 17)

    def test_failed_manual_resume_keeps_existing_morning_restore(self):
        brightness = self.light / "brightness"
        brightness.write_text("17")
        schedule.execute("pi-schedule", NIGHT)
        with patch.object(schedule, "set_backlight", side_effect=OSError("synthetic write denied")):
            failed = schedule.execute("resume", NIGHT)
        self.assertIsNotNone(failed["pi"]["error"])
        self.calls.clear()
        schedule.execute("pi-schedule", DAY)
        self.assertEqual(brightness.read_text(), "17")
        self.assertEqual(self.calls, [])

    def test_pi_morning_boot_restores_the_saved_value_not_the_firmware_default(self):
        brightness = self.light / "brightness"
        brightness.write_text("17")
        schedule.execute("pi-schedule", NIGHT)
        brightness.write_text("31")
        schedule.execute("pi-schedule", DAY)
        self.assertEqual(brightness.read_text(), "17")
        self.assertEqual(self.calls, [])

    def test_pi_schedule_respects_manual_resume_at_night(self):
        schedule.execute("pi-schedule", NIGHT)
        resumed = schedule.execute("resume", NIGHT)
        self.assertEqual((resumed["pi"]["desired"], resumed["pi"]["observed"]), ("on", "on"))
        self.assertFalse(any("KEYCODE_WAKEUP" in call for call in self.calls))

    def test_pi_schedule_waits_for_the_shared_lock(self):
        waiting = Event()
        original_flock = fcntl.flock

        def observe_lock(lock, mode):
            self.assertEqual(mode, fcntl.LOCK_EX)
            waiting.set()
            original_flock(lock, mode)

        with ThreadPoolExecutor(max_workers=1) as pool:
            with (self.state / "control.lock").open("r") as held:
                original_flock(held, fcntl.LOCK_EX)
                with patch.object(fcntl, "flock", side_effect=observe_lock):
                    result = pool.submit(schedule.execute, "pi-schedule", NIGHT)
                    self.assertTrue(waiting.wait(2))
                    self.assertEqual((self.light / "brightness").read_text(), "31")
            result.result(timeout=2)
        self.assertEqual((self.light / "brightness").read_text(), "0")
        self.assertEqual(self.calls, [])

    def test_pi_schedule_saves_intent_before_switching_off(self):
        with patch.object(schedule, "save_state", side_effect=OSError("synthetic disk failure")):
            with self.assertRaises(OSError): schedule.execute("pi-schedule", NIGHT)
        self.assertEqual((self.light / "brightness").read_text(), "31")
        self.assertEqual(self.calls, [])

    def test_off_persists_across_timer_and_restores_prior_brightness_idempotently(self):
        (self.light / "brightness").write_text("17")
        first = schedule.execute("off", DAY)
        self.assertEqual((first["pi"]["observed"], first["frame"]["observed"]), ("off", "off"))
        self.assertIsNone(first["pi"]["error"])
        self.assertEqual(self.intent()["restoreBrightness"], 17)
        schedule.execute("off", DAY)
        self.assertEqual(self.intent()["restoreBrightness"], 17)
        self.calls.clear()
        schedule.execute(None, DAY)
        self.assertEqual(self.calls, [])
        self.assertEqual((self.light / "brightness").read_text(), "0")
        resumed = schedule.execute("resume", DAY)
        self.assertEqual(resumed["pi"]["brightness"], 17)
        self.assertEqual(resumed["frame"]["observed"], "on")
        self.assertEqual(self.intent()["frameSchedule"], "enabled")
        self.calls.clear()
        schedule.execute("resume", DAY)
        self.assertFalse(any("KEYCODE_WAKEUP" in call or "force-stop" in call for call in self.calls))

    def test_night_resume_restores_pi_but_never_wakes_frame_then_schedule_can_wake_in_day(self):
        schedule.execute("off", DAY)
        self.calls.clear()
        result = schedule.execute("resume", NIGHT)
        self.assertEqual(result["pi"]["observed"], "on")
        self.assertEqual(result["frame"]["desired"], "off")
        self.assertEqual(result["frame"]["observed"], "off")
        self.assertFalse(any("KEYCODE_WAKEUP" in call for call in self.calls))
        schedule.execute(None, DAY)
        self.assertTrue(any("KEYCODE_WAKEUP" in call for call in self.calls))

    def test_resume_checks_live_helsinki_window_after_connection_delay(self):
        schedule.execute("off", DAY)
        self.calls.clear()
        with patch.object(schedule, "datetime") as clock:
            clock.now.return_value = DAY
            def delayed_connection(*args):
                if args == ("get-state",): clock.now.return_value = NIGHT
                return self.adb(*args)
            with patch.object(schedule, "adb", side_effect=delayed_connection):
                result = schedule.execute("resume")
        self.assertEqual(result["frame"]["desired"], "off")
        self.assertEqual(result["frame"]["observed"], "off")
        self.assertFalse(any("KEYCODE_WAKEUP" in call for call in self.calls))

    def test_status_is_read_only_and_does_not_connect_even_if_offline(self):
        before = {path.name: path.read_bytes() for path in self.state.iterdir()}
        with patch.object(schedule, "adb", return_value="offline") as adb:
            result = schedule.execute("status", DAY)
        self.assertEqual(result["frame"]["observed"], "unknown")
        self.assertIsNotNone(result["frame"]["error"])
        self.assertEqual([call.args for call in adb.call_args_list], [("get-state",)])
        self.assertEqual(before, {path.name: path.read_bytes() for path in self.state.iterdir()})

    def test_pi_failure_does_not_prevent_frame_off_and_partial_is_visible(self):
        (self.light / "brightness").unlink()
        result = schedule.execute("off", DAY)
        self.assertEqual(result["pi"]["observed"], "unknown")
        self.assertIsNotNone(result["pi"]["error"])
        self.assertEqual(result["frame"]["observed"], "off")
        self.assertEqual(self.intent()["desired"], "off")

    def test_frame_failure_leaves_pi_off_and_timer_does_not_replay_it(self):
        self.fail_sleep = True
        result = schedule.execute("off", DAY)
        self.assertEqual(result["pi"]["observed"], "off")
        self.assertEqual(result["frame"]["observed"], "on")
        self.assertIsNotNone(result["frame"]["error"])
        self.assertEqual(sum("KEYCODE_SLEEP" in call for call in self.calls), 1)
        self.calls.clear()
        schedule.execute(None, DAY)
        self.assertEqual(self.calls, [])

    def test_uncertain_resume_holds_timer_until_another_explicit_resume(self):
        schedule.execute("off", DAY)
        self.fail_wake = True
        result = schedule.execute("resume", DAY)
        self.assertEqual(result["pi"]["observed"], "on")
        self.assertIsNotNone(result["frame"]["error"])
        self.assertEqual(result["frameSchedule"], "held")
        self.assertEqual(self.intent()["frameSchedule"], "held")
        self.calls.clear()
        schedule.execute(None, DAY)
        self.assertEqual(self.calls, [])
        self.fail_wake = False
        self.assertEqual(schedule.execute("resume", DAY)["frameSchedule"], "enabled")

    def test_failed_schedule_enable_save_reports_actual_persisted_hold_without_replay(self):
        save = schedule.save_state
        for after_replace in (False, True):
            with self.subTest(after_replace=after_replace):
                schedule.execute("off", DAY)
                self.calls.clear()
                def failed_save(state):
                    enabling = state["frameSchedule"] == "enabled"
                    if not enabling or after_replace:
                        save(state)
                    if enabling:
                        raise OSError("synthetic schedule save failure")
                with patch.object(schedule, "save_state", side_effect=failed_save):
                    result = schedule.execute("resume", DAY)
                expected = "enabled" if after_replace else "held"
                self.assertEqual(result["frameSchedule"], expected)
                self.assertEqual(self.intent()["frameSchedule"], expected)
                self.assertIsNotNone(result["frame"]["error"])
                self.assertEqual(sum("KEYCODE_WAKEUP" in call for call in self.calls), 1)

    def test_no_saved_positive_brightness_is_not_guessed_but_frame_is_attempted(self):
        (self.light / "brightness").write_text("0")
        self.power = ASLEEP
        result = schedule.execute("resume", DAY)
        self.assertEqual(result["pi"]["observed"], "off")
        self.assertIsNotNone(result["pi"]["error"])
        self.assertEqual(result["frame"]["observed"], "on")

    def test_all_entrypoints_share_existing_lock_and_never_replace_it(self):
        lock_path = self.state / "control.lock"
        inode = lock_path.stat().st_ino
        with lock_path.open("r") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            for action in ("off", "resume", "status"):
                self.assertEqual(schedule.execute(action, DAY)["desired"], "unknown")
            with self.assertRaises(BlockingIOError): schedule.execute(None, DAY)
        self.assertEqual(self.calls, [])
        self.assertEqual(lock_path.stat().st_ino, inode)
        self.assertEqual(list(self.state.iterdir()), [lock_path])

    def test_invalid_state_prevents_all_mutations_and_timer_wake(self):
        (self.state / "intent.json").write_text('{"version": 1, "desired": "off"}')
        for action in ("off", "resume", "status"):
            result = schedule.execute(action, DAY)
            self.assertEqual(result["desired"], "unknown")
            self.assertIsNotNone(result["error"])
        with self.assertRaises(ValueError): schedule.execute(None, DAY)
        with self.assertRaises(ValueError): schedule.execute("pi-schedule", NIGHT)
        self.assertFalse(any("input" in call or "am" in call or "connect" in call for call in self.calls))
        self.assertEqual((self.light / "brightness").read_text(), "31")

    def test_status_with_missing_lock_never_creates_any_runtime_file(self):
        (self.state / "control.lock").unlink()
        result = schedule.execute("status", DAY)
        self.assertEqual(result["desired"], "unknown")
        self.assertIsNotNone(result["error"])
        self.assertEqual(list(self.state.iterdir()), [])
        self.assertEqual(self.calls, [])

    def test_already_matching_brightness_is_not_written_again(self):
        with patch.object(Path, "write_text") as write:
            result = schedule.execute("resume", DAY)
            self.assertIsNone(result["pi"]["error"])
            write.assert_not_called()

    def test_intent_save_failure_prevents_hardware_writes(self):
        with patch.object(schedule, "save_state", side_effect=OSError("synthetic disk failure")):
            result = schedule.execute("off", DAY)
        self.assertIsNotNone(result["error"])
        self.assertEqual(self.calls, [])
        self.assertEqual((self.light / "brightness").read_text(), "31")

    def test_unverified_actual_brightness_reports_error_without_touching_player(self):
        (self.light / "actual_brightness").unlink()
        (self.light / "actual_brightness").write_text("31")
        result = schedule.execute("off", DAY)
        self.assertEqual(result["pi"]["brightness"], 0)
        self.assertEqual(result["pi"]["actualBrightness"], 31)
        self.assertEqual(result["pi"]["observed"], "unknown")
        self.assertIsNotNone(result["pi"]["error"])
        self.assertEqual(result["frame"]["observed"], "off")


if __name__ == "__main__":
    unittest.main()
