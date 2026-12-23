# StreamTool desktop overlay

Shows overlay browser sources as transparent, always-on-top desktop windows, for streaming without
OBS or for seeing overlays outside it. Optional: the stack does not need it. It only talks to the
`overlays` service.

## Install

Installers are attached to each [GitHub release](https://github.com/Crash-Testers-Anonymous/Croft/releases):

| OS | File | Note: the builds are **unsigned** |
|---|---|---|
| Windows x64 | `…-win-x64.exe` | SmartScreen warns: **More info → Run anyway** |
| macOS | `…-mac-arm64.dmg` (Apple Silicon), `…-mac-x64.dmg` (Intel) | ad-hoc signed, not notarized: after copying to Applications run `xattr -dr com.apple.quarantine "/Applications/StreamTool Overlay.app"` |
| Linux x64 | `…-linux-x86_64.AppImage` or `…-linux-amd64.deb` | `chmod +x` the AppImage; transparency needs a compositor |

## Use

1. In the settings window, set the overlays service URL (the part before `/overlays/…` in a
   dashboard browser source URL) and the overlay token (the `token=` value in that URL). The token
   is stored in plain text in the app's `config.json`, as OBS does with the same URL.
2. **Refresh list**, pick an overlay, **Add**.
3. With **Click-through** off, a window has a dashed outline and can be dragged; position and size
   can also be typed in. Turn click-through on to make the mouse pass through it.

The tray icon shows or hides each window, toggles click-through, opens settings and quits.

## Build

```sh
npm ci
npm run build --workspace @streamtool/electron-overlay
npm run start --workspace @streamtool/electron-overlay          # run it
npm run dist  --workspace @streamtool/electron-overlay          # installer for this OS, in release/
```

`.github/workflows/desktop.yml` builds all three.

`renderer/vendor/stream-background.iife.js` is `@ctz/stream-background` 0.2.1, copied in because
GitHub's macOS and Windows runners cannot reach the private npm registry.
