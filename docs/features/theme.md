# Your own look

Croft comes with a plain look in blue, indigo and amber. Overlays, the viewer pages and the colours new
wheels, lights and badges start with all follow four colours that you can set. Your graphics stay with
you: nothing of them has to go into Croft's code.

## Colours

Set them in `.env` (Docker Compose) or under `theme` in the Helm values, as `#rrggbb`. Leave one out to
keep the default.

| Compose | Helm | Default | Where |
|---|---|---|---|
| `THEME_PRIMARY` | `theme.primary` | `#38bdf8` | frames, headings, the main colour |
| `THEME_SECONDARY` | `theme.secondary` | `#6366f1` | the second colour, next to the first |
| `THEME_ACCENT` | `theme.accent` | `#fbbf24` | numbers, winners, progress |
| `THEME_DARK` | `theme.dark` | `#0f172a` | behind text |

Run `make up` (or `helm upgrade`) and refresh the browser sources in OBS. A colour you picked for one
overlay on the dashboard still wins there.

The dashboard itself keeps its own colours.

## Background of the stream screens

The starting soon, BRB and ending screens have a plain moving background in your colours. To use your own,
which can be any web page:

1. Dashboard → **Overlays** → add a custom overlay with your background, for example `my-background`. Upload
   its `index.html` with its files, or paste the HTML.
2. Overlays → `screens` → settings → **Own background**: `my-background`.

`THEME_BACKGROUND` (Helm: `theme.background`) sets that name for a new install.

## In a custom overlay

Use the same colours, and your overlay follows the theme:

```css
.box { border: 2px solid var(--croft-primary); background: var(--croft-dark); }
```

```js
ctx.fillStyle = streamtool.theme.accent; // primary, secondary, accent, dark
```
