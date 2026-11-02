# P200 daily schedule

The Pi owns `photoframe-schedule.timer` and `photoframe-schedule.service`.
Each minute, and after boot, it applies the current **Europe/Helsinki** window:

- **07:00 inclusive–23:00 exclusive:** wake the frame and show Show Manager.
- **23:00–07:00:** sleep using `KEYCODE_SLEEP`, never a power toggle.
- Finland's summer/winter time follows the installed timezone database.
- Daytime checks reclaim the foreground if Frameo or another app takes over.
  This also means a manual Exit to Frameo lasts until the next check; pause the
  timer for Frameo updates or maintenance. Native Show Manager Settings stay usable.

Only `192.168.68.129:5555` is controlled, through the existing Pi ADB server
on loopback5037. The helper never starts/restarts shared ADB, disables Frameo,
installs an APK, changes global brightness, or touches the TV/slideshow.
A morning wake or foreground correction restarts only our app to load a fresh
page; its saved image, URL and brightness remain. Ordinary network-load failures
still use the native Retry control.

If Wi-Fi ADB is unavailable, the unit fails visibly and the next minute checks
again. It may reconnect the same known serial; device reboot may still require
manually re-enabling/authorizing Wi-Fi ADB. A hard power-off cannot be woken this way.

## Install/update (approved operation only)

For an update, first record whether the timer was enabled/active, then use the
pause commands below to stop the timer and service before replacing files.
Retain existing installed scripts/units as recovery copies. Resume only the
previously approved schedule after validation; do not enable a previously paused
timer as an incidental update. The enable/start commands below are for an approved
first activation. Pause this schedule during conflicting APK/device maintenance.

Copy the three files from `deploy/photoframe-schedule/` to the Pi, then:

```sh
sudo install -d -m 0755 /opt/photoframe-schedule
sudo install -m 0644 photoframe-schedule.py /opt/photoframe-schedule/photoframe-schedule.py
sudo install -m 0644 photoframe-schedule.service photoframe-schedule.timer /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/photoframe-schedule.service /etc/systemd/system/photoframe-schedule.timer
sudo systemctl daemon-reload
sudo systemctl enable --now photoframe-schedule.timer
sudo systemctl start photoframe-schedule.service
```

## Inspect/pause

```sh
systemctl list-timers photoframe-schedule.timer
systemctl status photoframe-schedule.service --no-pager
sudo journalctl -u photoframe-schedule.service -n 20 --no-pager
sudo systemctl disable --now photoframe-schedule.timer
sudo systemctl stop photoframe-schedule.service
```

Stopping the timer/service leaves the frame's current screen/power unchanged.
No files or app preferences need restoring. Re-enable the timer to resume.

## Synthetic checks

```sh
python3 -B -m unittest discover -s test -p photoframe_schedule_test.py
systemd-analyze verify deploy/photoframe-schedule/photoframe-schedule.service deploy/photoframe-schedule/photoframe-schedule.timer
```
