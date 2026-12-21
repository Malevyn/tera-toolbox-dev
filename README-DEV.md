# TERA Toolbox — dev build

Your own Toolbox fork with the new UI and a packet inspector. Mods work the same as before.

## Install

Use the installer from the [latest release](https://github.com/Malevyn/tera-toolbox-dev/releases/latest).
To keep your mods from an older Toolbox, copy its `mods` folder into the new install folder
(by default `%LOCALAPPDATA%\TeraToolbox`).

## What's new

- **New UI** — opens at 743 × 514 like the original; drag the edges to resize or use the maximize button / double-click the title bar; it remembers your size. Thin border around the window, dark or light, with Console, Mods, Get mods, Packets and Settings.
- **Console** — each line shows which mod it came from; filter to warnings or errors; search; save.
- **Mods** — on/off and auto-update switches, warnings per mod, readme/support/uninstall in the ••• menu.
- **Packets (dev)** — press Record to capture every packet:
  - ↓ = server → game, ↑ = game → server
  - flags: `mod` (sent by a mod), `edited` (changed by a mod), `blocked` (silenced by a mod)
  - click a packet to see its parsed fields or a hex dump; Copy copies either one
  - filter by name: `S_CHAT, C_PLAYER` shows only those; `-S_NPC` hides matches
  - when not recording, nothing is hooked, so the proxy runs exactly as before

- **Faster packet handling** — about 2x faster with a typical set of mods. Mods see exactly the same
  packets, flags and results as before (checked against the original on thousands of random mod setups).
  One tiny difference: `event.$fake`, `$incoming`, `$modified`, `$silenced` now come from the event's
  prototype, so `event.hasOwnProperty('$fake')` is false. Reading them works the same.
- **Crashing mods are turned off** — if a mod throws 20 errors within 10 seconds, it's turned off for that
  connection and loads again the next time you connect. Core mods are never turned off.
  Only the first 3 errors per mod are logged in full, so a broken mod can't flood the log or lag the game.
- **Timing (dev)** — press Measure to see how much time each mod spends on packets, its slowest call,
  and the packet it spends most time on. Nothing is measured until you press Measure.

## Build flags (`bin/devbuild.js`)

- `DEV_BUILD: true` shows the Packets and Timing tabs and the DEV badge. Set it to `false` for friends.
- Toolbox updates itself from **this repository** (`REPOSITORY` in `bin/devbuild.js`, used by
  `bin/update-self.js`). `manifest.json` lists every file's hash; GitHub Actions rebuilds it on each push.
- `LOCK_SELF_UPDATE: true` turns self-update off completely.

## Releases

- Change `VERSION` in `bin/devbuild.js` and push to master: GitHub builds `TeraToolboxSetup.exe` and publishes it as release `v<VERSION>`.
  You can also push a tag like `v1.0.1`, or run *Actions → Build installer* by hand.
- The newest installer is always at
  `https://github.com/Malevyn/tera-toolbox-dev/releases/latest/download/TeraToolboxSetup.exe`.

## Files changed from the original

| File | Change |
|---|---|
| `bin/gui/main.html`, `css/app.css`, `js/app.js` | New UI (old main.js, main.css, themes, icon font removed) |
| `bin/packet-inspector.js` | New: packet capture |
| `node_modules/tera-network-proxy/lib/connection/dispatch.js` | Faster hook handling, error limits, crashing-mod detection, timing |
| `node_modules/tera-network-proxy/lib/connection/hook-stats.js` | New: shared timing numbers |
| `bin/devbuild.js` | New: dev build flag |
| `bin/loader-gui.js` | Window controls, save log, inspector messages, no update check in dev build, warnings no longer shown as errors |
| `bin/update.js` | "Auto-update disabled for module X" is a normal message, not a warning |
| `bin/connection-manager.js` | Tells the inspector when a game connection opens/closes; turns off crashing mods |
| `bin/index-gui.js`, `bin/index-cli.js` | Skip self-update when `LOCK_SELF_UPDATE` is on |
| `bin/update-self.js` | Updates from this repository |
| `build_manifest.py` | Works on any OS; skips `.github` and `installer` |
| `installer/TeraToolbox.iss`, `.github/workflows/*` | Installer and automatic releases |
| `config.json` | Theme `dark` |
