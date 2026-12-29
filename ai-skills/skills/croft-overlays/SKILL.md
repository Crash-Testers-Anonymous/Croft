---
name: croft-overlays
description: Use when somebody wants to change how Croft looks on stream, add its overlays to OBS, or make their own overlay with HTML, CSS and JavaScript that reacts to chat, follows, subs or other stream events.
---

# Overlays in Croft

| Task | Page |
|---|---|
| Colours, logo, background | https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/features/theme.md |
| The built-in overlays and what they react to | https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/features/overlays.md |
| A new built-in overlay, with settings in the dashboard | https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/docs/develop/overlay-settings.md |

## Into OBS

Copy the link from **Overlays** on the dashboard into a Browser Source. It carries a token: never show it on
stream or post it. A link without it stays empty. Every overlay has a **Test fire** button.

## An own overlay

One folder with an `index.html`, or paste the page under **Overlays** on the dashboard. Croft adds its helper to the
page by itself.

```html
<body style="background: transparent; color: var(--croft-primary)">
  <div id="last"></div>
  <script>
    streamtool.on('follow', (event) => {
      document.getElementById('last').textContent = event.source.displayName + ' followed';
    });
  </script>
</body>
```

- `streamtool.on(type, fn)`, or `'*'` for every event. An event has `type`, `platform`, `source` (`displayName`)
  and `data`.
- Names and messages come from viewers: put them in `textContent`, never in `innerHTML`.
- Use `var(--croft-primary)`, `--croft-secondary`, `--croft-accent` and `--croft-dark`, or `streamtool.theme` in
  scripts. The overlay then follows the look of the host.
- Keep the background transparent, and show nothing until something happens.
- Load files from the overlay's own folder, not from other sites.
- Try it in a normal browser with the same link before it goes into OBS.
