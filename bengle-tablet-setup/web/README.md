# Decent tablet setup in Chrome

A web page that does what `setup-bengle-tablet.sh` and `clickthrough.py` do, from Chrome over WebUSB, with nothing to install.

- **USB keyboard and mouse:** the page registers them on the tablet over Android Open Accessory 2 (`src/aoa.js`). It clicks through Samsung's setup screens at measured positions (`src/clickthrough.js`).
- **adb:** it uses Tango (`@yume-chan/adb`) for adb from the browser (`src/adb.js`), then runs the setup steps (`src/setup.js`).
- **Identify before setup:** before USB debugging is on, it reads the model and Samsung firmware over MTP (`src/probe.js`). It refuses tablets it has no measured profile for.
- **Already set up:** a tablet that's already set up can be erased (factory reset) and done again.

## Run it locally

```
npm install
npm run build
python3 dev-server.py        # http://127.0.0.1:8790/  (?dev shows the start-at-step menu)
```

- **Downloads:** `dev-server.py` proxies the latest Decaid release from GitHub and serves `../help-app`'s APK.
- **Wi-Fi:** in dev mode the page reads the Wi-Fi details from `../wifi.conf`. That file is never committed.

## Things to know

- **Mac adb server:** stop it first (`adb kill-server`). If it runs, it holds the tablet's adb interface and Chrome can't use it. `adb devices` starts it again.
- **Device picker:** the first time, a person has to pick the tablet in Chrome's list. Chrome closes that list by itself when a browser extension is driving the tab.
- **Jammed USB:** once, the tablet's USB jammed just after USB debugging was switched on. The page gives up on any USB request after 5 seconds and asks for a replug. If that isn't enough, restart the tablet.
- **New firmware:** new tablets or firmware need their setup screens measured, then a profile added in `src/probe.js`.
