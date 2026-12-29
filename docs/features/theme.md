# Your own look

Croft comes with a plain look in blue, indigo and amber. Make it yours on the dashboard's **Your look**
page. Nothing of it goes into Croft's code or configuration: your colours are saved in the database, your
files on the overlay volume.

## Colours

Four colours drive all overlays, the pages viewers open, and what a new wheel or badge starts with:

| Colour | Default | Where |
|---|---|---|
| Main | `#38bdf8` | frames, headings |
| Second | `#6366f1` | next to the first |
| Jumps out | `#fbbf24` | numbers, winners, progress |
| Behind text | `#0f172a` | panels |

Open overlays load again when you save. An overlay with a colour setting of its own follows the look until
you pick another colour for it on the **Overlays** page. The dashboard keeps its own colours.

## Graphics

Upload them under **Files** on the same page (pictures up to 10MB, video up to 50MB), then choose:

- a **logo** for the starting soon, BRB and ending screens;
- a **background** for those screens: a picture, a video, or a web page. Without one you get a plain moving
  background in your colours.

For a background that is a web page (HTML, scripts), add it as a custom overlay on the **Overlays** page and
enter its name.

## Through a volume

Custom overlays are folders on a volume, so you can also put them there yourself; Croft finds them within
seconds. One folder per overlay, with an `index.html`:

| | Folder |
|---|---|
| Docker Compose | `packages/overlays/user/<name>/` next to `docker-compose.yml` |
| Kubernetes | the volume claim `<release>-overlay-user`, `/repo/packages/overlays/user/<name>/` in the `overlays` pod |

## In a custom overlay

Use the same colours, and your overlay follows the look:

```css
.box { border: 2px solid var(--croft-primary); background: var(--croft-dark); }
```

```js
ctx.fillStyle = streamtool.theme.accent; // primary, secondary, accent, dark
```
