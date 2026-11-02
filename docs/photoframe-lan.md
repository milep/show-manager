# Photoframe LAN access

## Current route

Open this URL on the P200 browser or use it as the Android wrapper's page URL:

```text
http://192.168.68.126:8080/photoframe/
```

Traffic path: frame Wi-Fi → Pi LAN gateway → Tailscale → Show Manager at
`http://100.65.130.34:4791`. The Mac, USB, and ADB tunnels are not required for
page access. Wi-Fi ADB remains a separate, optional administration channel.

The LAN leg uses HTTP, not HTTPS. Treat the home LAN as trusted; do not port-forward
8080 to the internet or load untrusted content into a privileged WebView bridge.
Reserve the Pi's 192.168.68.126 address in DHCP so the URL and listener stay valid.

## Pi service

- Unit: `/etc/systemd/system/photoframe-proxy.service`, enabled at boot.
- Script: `/opt/photoframe-proxy/photoframe-proxy.py`, owned by root.
- Runtime: existing Python 3 standard library, non-root user `pi`.
- Binds only `192.168.68.126:8080`; also checks that clients are in
  `192.168.68.0/24`. This is LAN trust, not per-device authentication.
- Exact read-only page/API allowlist: `/photoframe`, `/photoframe/`,
  `/api/photoframe/time`.
- `/assets/` allows flat filenames containing letters, digits, hyphens and
  underscores, with extensions js/css/woff2/svg/png/ico. These are static assets,
  not authenticated application data. Missing assets returning fallback HTML are
  rejected.
- GET/HEAD only. Management paths return 404; writes return 405.
- Client credentials, Host and access-mode headers are not forwarded.
- Upstream redirects are not followed. No browser cookies or upstream redirect
  locations are relayed. Upstream errors return a generic 502.
- Upstream request timeout: 8 seconds; response limit: 5 MiB.
- No Godet proxy/firewall/service changes and no Pi slideshow/TV service changes
  are needed for this gateway.

The gateway is deliberately narrow and intended for a small trusted household
LAN, not an internet-facing general proxy. New frame APIs/extensions must be
reviewed and explicitly allowed; never expand it into a catch-all for Show Manager.
Hashed asset names can change without gateway reconfiguration.

## Source and installation

Repository sources: `deploy/photoframe-lan/photoframe-proxy.py` and
`deploy/photoframe-lan/photoframe-proxy.service`.

From Godet, use `ssh raspberrypi` and copy those files to the Pi. On the Pi:

```sh
sudo install -d -m 0755 /opt/photoframe-proxy
sudo install -m 0644 photoframe-proxy.py /opt/photoframe-proxy/photoframe-proxy.py
sudo systemd-analyze verify photoframe-proxy.service
sudo install -m 0644 photoframe-proxy.service /etc/systemd/system/photoframe-proxy.service
sudo systemctl daemon-reload
sudo systemctl enable --now photoframe-proxy.service
```

For updates, keep a copy of the installed script/unit before replacing them.
Stop only `photoframe-proxy.service` first; replace and validate the files, reload
systemd, then start that service (do not re-enable or restart unrelated services).
See [deployment boundaries](deployment.md#pi-and-photoframe-boundaries).

## Checks and recovery

Repository-only regression checks use synthetic loopback servers, not the Pi:

```sh
python3 -B -m unittest discover -s test -p photoframe_proxy_test.py
systemd-analyze verify deploy/photoframe-lan/photoframe-proxy.service
```

On the Pi:

```sh
systemctl is-active photoframe-proxy.service
systemctl is-enabled photoframe-proxy.service
sudo journalctl -u photoframe-proxy.service -n 30 --no-pager
sudo ss -ltnp 'sport = :8080'
systemctl show photoframe-proxy.service -p MainPID -p ControlGroup -p ExecStart
curl --disable --noproxy '*' --connect-timeout 2 --max-time 10 --fail --silent --show-error \
  http://192.168.68.126:8080/api/photoframe/time
```

Confirm the Pi listener belongs to the intended service main process/control
group and installed script. The curl must complete successfully with valid fresh
JSON, not merely print HTTP 200 headers.
From a LAN device, verify complete page HTML, all referenced assets, and the JSON
time API using bounded, proxy-bypassed requests. Check `/`, `/playlist-manager`, `/api/auth/access`, `/api/status`, and
`/api/tv/power-toggle` return 404. POST to `/api/tv/power-toggle` must return 405
without forwarding to Godet. Tailnet IP `100.116.239.116:8080` should not listen.
Capture a frame screenshot to confirm the page actually renders and updates.

Open the browser remotely from the Pi (not the TV):

```sh
adb -s 192.168.68.129:5555 shell input keyevent KEYCODE_WAKEUP
adb -s 192.168.68.129:5555 shell am start \
  -n com.android.browser/.BrowserActivity \
  -a android.intent.action.VIEW \
  -d http://192.168.68.126:8080/photoframe/
```

Rebooting the Pi need not involve ADB. The gateway starts independently of the
frame. Network ADB on the frame may need USB re-enabling after its own reboot.
Browser autostart, permanent kiosk mode and native brightness control are not
configured by this gateway.

## Rollback

```sh
sudo systemctl disable --now photoframe-proxy.service
```

This closes the LAN listener without changing Show Manager, Tailscale, TV control,
or the slideshow. Retain the installed files for repair. Re-enable with
`sudo systemctl enable --now photoframe-proxy.service`.
