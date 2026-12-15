# Display controls and schedules

The trusted Show Manager root page has **Displays off**, **Resume displays** and
**Check status**. Public/QR sessions cannot use the display API. Mutations require
an explicit same-origin JSON request. These controls do not touch TV playback,
Pi mpv, media, show releases, persisted playback pause, or playlist state.

- **Displays off:** persist a manual hold, set Pi DSI backlight brightness to zero,
  and sleep the P200 using `KEYCODE_SLEEP` (never a power toggle).
- **Resume displays:** restore the Pi's saved positive brightness. Release the frame
  hold only after the frame operation is verified. The P200 is awake only during
  **07:00 inclusive–23:00 exclusive Europe/Helsinki**; at night Resume keeps it asleep.
- Pi mpv keeps running throughout. The P200 timer and status do not change the Pi
  backlight. Resume with an already-positive Pi brightness leaves it alone.
- Repeated Off preserves the saved positive brightness, not zero. If no prior
  positive value is known, Resume reports a Pi error rather than guessing a value.
- Each device is attempted independently after intent is saved. Errors and partial
  outcomes are shown per device; transport loss means unknown, not success or rollback.
  There are no automatic manual-command retries.

The Pi is the single state/locking owner: `/var/lib/show-manager-displays/intent.json`
(version 1, `desired`, `frameSchedule`, `restoreBrightness`, and optional
`piScheduledOff`) and the stable `control.lock` inode. All commands use the same
lock. Only the Pi boundary timer waits for it, within the service timeout.
Other busy calls fail visibly. The helper saves intent before hardware writes.
Off holds the schedules across reboot. An unverified frame
Resume leaves the frame held until another explicit Resume; the timer does not replay
that manual operation. A verified frame Resume enables normal scheduling even if the
Pi backlight failed (a partial result). If the enabling save itself fails, the response
re-reads persisted intent instead of falsely promising a hold: replacement may already
have completed. Pi blanking is not automatically re-enforced if a reboot/another tool
resets its sysfs brightness.

The existing `photoframe-schedule.timer` checks once a minute and after boot. With
no manual state yet, or after a verified Resume, it follows Europe/Helsinki including
DST: wake/show Show Manager by day, sleep by night. Daytime foreground recovery
restarts only our frame app, preserving its preferences. Native Settings remain
usable. Exit to Frameo lasts until the next enabled check; pause the timer for maintenance.
Held checks do not contact the frame at all. Enabled schedule failures remain visible
in the unit journal and the next scheduled check reconciles normally.

Only `192.168.68.109:5555` is controlled, through the existing Pi ADB server on
`127.0.0.1:5037`. Reserve `192.168.68.109` for the frame in the router's DHCP
settings; the helper uses a fixed address and cannot follow lease changes. Mutations
may reconnect that serial, never start/restart shared ADB or scan. Wi-Fi ADB
authorization may need manual recovery after device reboot.
A hard-powered-off frame cannot be woken. The helper never changes frame brightness.

## Pi touchscreen schedule

`pi-display-schedule.timer` checks at boot and at 07:00 and 23:00 Helsinki time.
At night it saves the current brightness and sets the Pi touchscreen backlight to
zero. In the morning it restores the saved level only if the schedule verified
that it turned the backlight off. It does not contact the P200 or TV or stop mpv.
If the backlight went dark but the helper could not save the result, use Resume
to restore the saved brightness.

**Displays off** holds the Pi schedule until **Resume displays**. The Pi timer does
not write the backlight while that hold is active. Resume can light the Pi at
night; the next scheduled check uses the normal time window.

Install `pi-display-schedule.service` and `pi-display-schedule.timer` from
`deploy/photoframe-schedule/` with the current helper and existing state directory.
Reload systemd and enable and start `pi-display-schedule.timer` only. This does not
enable the separate P200 timer. To pause the Pi schedule, use
`sudo systemctl disable --now pi-display-schedule.timer`. If it is dark, use
**Resume displays** to restore the backlight. Do not reinstall an older helper
while the intent file contains `piScheduledOff`: older versions reject that field.

## Status and uncertainty

The helper's `status` command (and `GET /api/displays`) reads saved intent, Pi
`brightness`/`actual_brightness`, and existing ADB power state only. It never connects,
wakes, launches, or writes state. It opens an already-provisioned lock file read-only.
Desired and observed power are separate; malformed, offline, busy, or unavailable
observations are unknown. Pi observed on/off comes from the sysfs readings, not a
physical light measurement. Frame power verification is not proof of visible pixels.
Status is a one-time observation, not active polling; **Check status** is read-only.
HTTP 200 carries per-device results, not a both-success flag.

Each helper invocation has a 45-second ADB budget (each subprocess at most ten
seconds). SSH uses batch mode, a five-second connect timeout, and a 55-second host
deadline. Lost SSH does not roll back a command: the helper ignores hangup and holds
the Pi lock until it finishes. Inspect status before choosing any new manual action;
do not automatically replay an uncertain request.

## Install/update (separate approved operation only)

Source/build changes do not activate this feature. Install/update the Pi helper and
unit, and deploy the host application separately with approval. Until then the card
shows unavailable/unknown without blocking the existing application startup snapshot.
Both the host and timer use the versioned `display-controls-v1.py` entrypoint.
The legacy `photoframe-schedule.py` ignores arguments and must never be called for
status/manual controls. Host-first updates safely report the versioned helper missing.
No APK change is needed. Backlight hardware behavior must be checked separately with
authorized device testing; repository tests use fake sysfs/ADB only.

For an update, record whether the timer was enabled/active, pause timer/service, and
wait for manual helper calls to finish before replacing files. Retain installed
scripts/units and `intent.json` as recovery copies. Never replace/unlink `control.lock`
while a helper could be running. Do not remove intent on update: that would lose a
manual hold and saved brightness. Resume only the previously approved timer state;
do not enable a previously paused timer incidentally.

Copy the helper and the two `photoframe-schedule` units from
`deploy/photoframe-schedule/` to the Pi, then provision:

```sh
sudo install -d -m 0755 /opt/photoframe-schedule
sudo install -d -o pi -g pi -m 0700 /var/lib/show-manager-displays
sudo -u pi sh -c 'umask 077; : >> /var/lib/show-manager-displays/control.lock'
sudo install -m 0644 photoframe-schedule.py /opt/photoframe-schedule/display-controls-v1.py
sudo install -m 0644 photoframe-schedule.service photoframe-schedule.timer /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/photoframe-schedule.service /etc/systemd/system/photoframe-schedule.timer
sudo systemctl daemon-reload
```

`StateDirectory=show-manager-displays` gives the hardened timer service its one
writable state directory under `ProtectSystem=strict`. Keep `ProtectHome=read-only`
and `PrivateDevices=true`: the timer uses loopback ADB, never sysfs writes. Manual
SSH runs as the configured Pi user (`pi`), using its existing `video` group access to
the brightness attribute of one supported backlight (`10-0045` or
`panel_backlight@1`). The Pi timer uses the same access and cannot use ADB.
No sudo, `bl_power`, or device permission changes are needed for brightness writes.
If brightness access fails, resolve it explicitly rather than broadening permissions.

These commands are only for an approved first schedule activation:

```sh
sudo systemctl enable --now photoframe-schedule.timer
sudo systemctl start photoframe-schedule.service
```

## Inspect/pause/recover

```sh
systemctl list-timers photoframe-schedule.timer
systemctl status photoframe-schedule.service --no-pager
sudo journalctl -u photoframe-schedule.service -n 20 --no-pager
sudo systemctl disable --now photoframe-schedule.timer
sudo systemctl stop photoframe-schedule.service
# Read-only, as pi; off/resume are manual mutations requiring approval:
python3 -B /opt/photoframe-schedule/display-controls-v1.py status
```

Stopping the timer leaves physical power unchanged; enabling it does not clear a
manual hold. Use explicit Resume to release that hold. Corrupt intent fails closed:
pause the timer, preserve the file, and restore a known-valid copy while no helper
runs. Do not delete intent as a casual recovery step. If no positive Pi brightness
was captured, restore a known valid positive brightness manually under device-operation
approval before using Off/Resume again. Rollback must retain the new state-aware
helper while a manual hold matters: older helpers ignore it.

## Synthetic checks

```sh
python3 -B -m unittest discover -s test -p photoframe_schedule_test.py
./scripts/with-node.sh npm test -- test/displays.test.ts test/displays-api.test.ts
systemd-analyze verify deploy/photoframe-schedule/photoframe-schedule.service deploy/photoframe-schedule/photoframe-schedule.timer
```
