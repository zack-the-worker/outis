# Outis UI

Derived from the `spatial_browser_profile_manager.html` mockup (a single HTML file using the Tailwind
CDN) into a set of rules and reusable code for the whole application, built with
Tailwind CSS v4.

The original mockup file is no longer in the repo because everything in it now lives in `ui/`.

```bash
npm run ui:build
```

```bash
npm run ui
```

Then open <http://127.0.0.1:7777/>. While editing code use `npm run dev` (restarts the server and rebuilds the CSS automatically); if you only edit CSS, also run `npm run ui:watch`
in another window.

The UI must be **served by the Local API itself** (`npm run ui`), not by
an arbitrary static server. Two reasons: it shares the origin, so CORS does not have to be opened on
an API that can control every browser, and the server injects the token into the page, so
no token sits ready in a static file. Opened with another server, the page shows
a red banner that says exactly what to do.

Every view runs on real API data. Until an AI app has both the MCP entry and the skill, `lib/app/mcp.mjs` shows a banner
and the sidebar button turns primary (`mcpSetup` in `lib/api.mjs` decides).

## What is in here

| File | Role |
| --- | --- |
| `src/theme.css` | Colour / shadow / radius / type tokens, dark and light versions, then mapped to Tailwind |
| `src/components.css` | Class recipes: surfaces, buttons, pills, fields, switches |
| `src/app.css` | Tailwind entry point |
| `lib/html.mjs` | `html` tagged template (escaping built in), `cx`, `mount` |
| `lib/components.mjs` | Pure components that know nothing about profiles |
| `lib/app-components.mjs` | Domain pieces: `ProfileCard`, `SessionRow`, `CheckRow` |
| `lib/api.mjs` | Local API client, plus the place where data is converted to the shape the UI needs |
| `lib/app.mjs` | Entry point: one listener for the whole page, then start-up |
| `lib/app/` | One module per part of the page: `state`, `stream` (SSE + fallback polling), `render`, `listing` (search, paging), `modal`, `sidebar`, `profiles`, `drawer`, `profile-form`, `rename`, `menu`, `workflows`, `proxies`, `credentials`, `mcp` |
| `lib/forms.mjs` | Profile-form logic without the DOM: pre-filled names, and edits that survive a redraw |
| `lib/paging.mjs` | Search (diacritic-insensitive, multi-word) and pagination shared by every list page |
| `dist/app.css` | Built CSS; do not edit by hand |

No framework. A component is a function that returns an HTML string, so it can be composed anywhere;
if you later move to React/Svelte the CSS (`theme.css` + `components.css`) stays as is, and only
the thin function layer in `lib/` needs rewriting.

## Rules

### 1. Never write colour codes straight into markup

Every colour goes through a token. In HTML use the Tailwind utilities generated from tokens
(`bg-accent`, `text-ink-2`, `border-line`), in CSS use `var(--accent)`.

Reason: the app has two themes and they change at runtime. `bg-white/5` looks fine in dark
and vanishes in light. The `--hover-wash` token exists for exactly that case.

Any token present in `:root` must be present in `html.light`. If one is missing it falls back to
the dark value and shows the wrong colour.

### 2. Four surface layers, do not invent a fifth

| Layer | Class | Used for |
| --- | --- | --- |
| Environment | `body` | Page background, gradient, holds no content |
| L1 | `.spatial-window` | The main window. One per screen |
| L2 | `.spatial-card`, `.spatial-sidebar` | Content that sits *inside* the window. Bevel only, no outer shadow |
| L3 | `.spatial-drawer`, `.spatial-ornament` | Floats *above* the content: drawer, modal, dropdown, toast |
| Recessed | `.spatial-recessed` | Everywhere that takes input: input fields, segmented track, endpoint display |

Depth tells a story: recessed is where you type, L2 is where you read, L3 is what is
blocking L2, so it always comes with a backdrop and can always be closed with `Esc`, one layer at a
time: a dialog first, then the drawer behind it.

A clickable card gets `.is-interactive` (or is made an `<a>`/`<button>`); a card that is only
for reading does not. A hover colour change on something that cannot be clicked lies to the user.

### 3. Buttons have 5 levels, chosen by purpose rather than by eye

| Level | Variant | Used for | Count |
| --- | --- | --- | --- |
| 1 | `primary` | The main action of the whole area: New profile, Save changes | One per area |
| 2 | `start` | Run an object. Neutral at rest, turns matcha on hover | One per card |
| 3 | `stop` | Stop something that is running | Takes the place of level 2 |
| 4 | `secondary` | Secondary actions: Check network, Copy, Freeze | As many as needed |
| 5 | `ghost` | Ghost icon buttons: three dots, clear search, eye | As many as needed |

Level 2 is deliberately *not* solid matcha: a grid of 12 cards with 12 matcha buttons
leaves nowhere to be the accent. It only turns green while the pointer is on it.

The light-pink `stop` means **stop the process**, not **delete data**. Deleting
lives in the three-dot dropdown with `.menu-item.is-danger` and must ask for confirmation.

`Button({ variant: 'start' })` and `'stop'` add their own symbol (triangle / square).
Do not pass `icon` for those two, so the whole app shares one symbol.

### 4. Four control heights

| Token | px | Used for |
| --- | --- | --- |
| `h-ctl-lg` | 34 | Header, main CTA, inputs in forms |
| `h-ctl-md` | 32 | Buttons on cards, nav items, inputs in the drawer |
| `h-ctl-sm` | 28 | Secondary buttons in a row, buttons in the ornament, menu items |
| `h-ctl-xs` | 24 | Buttons inside a field |
| `h-chip` | 26 | Chip inside a 34-high recessed track |

The UI is deliberately compact (it is a tool people keep open next to other windows), so these are smaller than the
mockup's 42/40/36/30. Change density through these tokens, not per screen. Add a fifth step and a sixth will follow.

The one exception is the **sidebar**, which keeps the roomier original sizes (42/40/36/30, chip 34, `text-body` 13.5,
`text-sm` 12.5, `text-xs` 12, `text-micro` 11.5, `rounded-field` 12) so navigation stays easy to hit. It does this by
redefining the size variables on `.spatial-sidebar` in `src/components.css`: the radius, type and height tokens sit in a
plain `@theme` block (not `inline`), so their utilities read `var(--spacing-ctl-md)` and so on, and anything rendered
inside the sidebar follows without extra classes. Do the same for any other area that needs its own density.

### 5. Four status tones, used consistently

`running` (matcha) · `error` (pink) · `warn` (amber) · `neutral` (grey).

The label and the avatar of the **same object** always share a tone, and `toneOf(status)` takes care of
that. A running profile has a green avatar and a green pill; a profile in error has both
red. Users read the colour before they read the text.

The four profile states are fixed: `running`, `starting`, `stopped`, `error`. If you need a
fifth state, edit `StatusPill` rather than drawing a loose pill at the place of use.

### 6. Seven type steps

`text-display` 21 (view title) · `text-title` 17 (modal title) ·
`text-heading` 14.5 (card name) · `text-body` 13 (regular text) · `text-sm` 12
(secondary description) · `text-xs` 11.5 (column label) · `text-micro` 11 (port number).

No arbitrary `text-[Npx]`: use a step, so density stays a single change in `theme.css`.

Negative letter-spacing is already attached to the top three steps; no `tracking-*` is needed.

Every number that changes (RAM, CPU, uptime, port, size) goes in an element
with the `tabular-nums` class, otherwise the digits jump sideways on update.

Machine data (IP, host, endpoint, IANA time zone) uses `font-mono`.

### 7. Six radius steps

`rounded-window` 22 · `rounded-panel` 18 · `rounded-card` 14 · `rounded-menu` 12
· `rounded-tile` 10 · `rounded-field` 9 · `rounded-full` for every button and pill.

No arbitrary values. Buttons are always fully rounded, with no exceptions.

### 8. Components do not attach their own events

A component only sets `data-action` (and `data-id` when needed). The whole page listens with a single
listener on `document`; see `lib/app.mjs`.

That way re-rendering a whole block with `innerHTML` does not lose handlers, and no
function has to live on `window` as in the original mockup.

```js
Button({ label: 'Stop', variant: 'stop', attrs: { 'data-action': 'toggle-run', 'data-id': p.id } })
```

### 9. Every string goes through the `html` tagged template

```js
html`<h2>${profile.name}</h2>`   // escaped automatically
html`<div>${raw(svgString)}</div>` // inserted as is, only for content we generate ourselves
```

Profile names are set by the user and proxy strings come from configuration, so escaping has to be
the default, not something to remember to call. Forgetting to wrap in `raw` only breaks the display;
forgetting to call `escapeHtml` as in the original mockup becomes a vulnerability.

### 10. Tailwind does not see classes assembled from strings

```js
`grid-cols-${n}`          // wrong: generates no CSS
EQUAL_COLS[n]             // right: write each class out in full in an object
```

When you add a new source file, declare it in `src/app.css` with `@source`.

## Differences from the mockup

All colour, shadow and shape tokens are kept as is. The changes have reasons:

- **Added `:focus-visible`.** The mockup has none; keyboard users cannot see where
  they are.
- **Added `prefers-reduced-motion`.** Turns animation off when the system asks for it.
- **Switch uses `role="switch"` + `aria-checked`** instead of `data-on`, so screen
  readers can read the state.
- **`hover:bg-white/[0.05]` -> the `--hover-wash` token**, because the original is invisible in light
  mode.
- **Compact density**: smaller control heights, type steps and radii than the mockup (rules 4, 6, 7), and tighter
  padding on the window, cards, drawer and modal, so more fits on one screen (the sidebar keeps its original size).
- **The theme is remembered in `localStorage`** and applied before painting, so there is no flash of the wrong colour
  on reload.
- **The country flag is two letters** instead of an SVG, so no flag set has to be carried along.
  To replace it with a real SVG, edit `CountryBadge` in `lib/app-components.mjs`.

## Connecting to the Local API

### State arrives over a stream, with no polling

`app/stream.mjs` opens `GET /events` once and listens. The server pushes the full state of every
profile as soon as it connects, on every change (open, close, create, edit, delete, freeze,
or the user closing the Chrome window themselves), plus a **2-second** beat while a profile is
running: RAM and CPU change constantly, so there is no "change" to catch.

`EventSource` cannot send custom headers so it cannot be used: its only route is to put the token
in the query string, and URLs end up in access logs, browser history and the `Referer`
header. So the client uses `fetch` with an `Authorization` header and splits the SSE frames
itself from `res.body`.

When the stream drops, the `GET /profiles` polling loop starts again as before (2 seconds while a profile is
running, 10 seconds when none is, 5 seconds while in error) and reconnecting is retried with backoff 1 → 2 → 4 …
up to 30 seconds; once reconnected the polling loop is switched off.

Redrawing easily steals the caret of someone who is typing. Two places protect themselves: the header of
each list page does not redraw while that page's search box has focus
(`typingIn()` in `app/listing.mjs`), and the drawer does not redraw while the caret is inside it.

### Search and pagination

Every list page (Profiles, Sessions, Proxies, Credentials, Workflows) has a
search box in the header and a pagination bar under the list, **20 items per page**
(`PAGE_SIZE` in `lib/paging.mjs`). Filtering and slicing into pages happen on the client because the API returns
the full list at once; there is no `?page=` on the API.

- The state lives in `state.lists[<list>] = { q, page }`, and each list remembers its own. Typing or changing a filter
  goes back to page 1; if the list shrinks, the page is clamped
  to the last page that still has data.
- Search ignores case and diacritics; with several words, each one must be present.
- The search box only shows when the list has items (Profiles always shows it). Credentials
  only search name, service, username, website and field names; secret values
  are not in the list so they are never searched.
- To add a new list page: call `pageOf()`, put `ListSearch()` in the header (wrap the
  header in `if (!typingIn(key))`), attach `Pager()` after the list, and add the key
  to `state.lists` and `RENDER_LIST`.

### Converting the data shape lives in one place

The API returns raw data: `sizeBytes`, `lastOpenedAt`, `wsUrl`, a proxy with the password masked.
Components want strings ready to display. `toView()` in `lib/api.mjs` is the only
boundary between the two, so when the API changes only this file needs editing.

A few things are derived rather than returned directly by the API:

| The UI needs | Where it comes from |
| --- | --- |
| Country (flag) | `session.country`, otherwise the locale's region (`en-GB` → GB) |
| DevTools port | split out of `session.wsUrl` |
| Uptime | counted from `session.startedAt` on the client |
| RAM, CPU | `session.rssBytes` / `cpuPct`; the API sums the whole tree of Chrome child processes |

### The "error" state is remembered by the client

The API only has `stopped / starting / running / stopping`; when opening fails it returns 500 and
forgets. The UI needs to remember in order to show a red card, so `state.errors` keeps the error message
of the most recent open and clears it when the next open succeeds.

### The proxy password does not go round trip

`GET /profiles` returns `socks5://user:***@host:port`. If the drawer poured that value into a
field and sent it back on save, the real password would be replaced with `***`. So the drawer shows
the proxy read-only, with a separate **Change proxy** box: leaving it empty keeps it as is,
and to change it you re-enter the whole line. `Save changes` also only sends the fields that really
differ from the current values.

### Proxy: red when dead, quiet when only slightly flaky

`proxyIssue()` in `src/api/api.mjs` compares **the number of failures with the number of successful opens** within the same
60 seconds, then sorts into three levels:

| Level | Condition | UI |
| --- | --- | --- |
| `noise` | failures < 50% | nothing is reported; the figures are in the drawer |
| `flaky` | failures ≥ 50% but it still opens | yellow, "proxy is flaky" |
| `down` | failures and nothing ever opens | red, `status` becomes `error` |

Do not shorten this to "any error is red". The first version did that and was wrong at once: measured,
40/889 failures all fell on ad domains (`ads.yieldmo.com`,
`visitor.omnitagjs.com`...) that the upstream refuses to open, while every page the
user visits still loaded fully. A red card then lies in the opposite direction.

Two easy mistakes when touching this:

- `status` is then `'error'` but the process **is still running**. So `shown()` also sets the
  flag `running: true`, and `RunButton` / `ProfileCard` read
  `profile.running ?? profile.status === 'running'`. Reading `status` directly would turn the Stop
  button into Start while Chrome is still open.
- `proxyIssue.detail` is the forwarder's raw message, in the form
  `www.google.com:443 -> upstream refused: HTTP/1.1 503 ...`. To find the error code you must
  cut after the arrow, otherwise you pick up port `443`.

### Everything is wired to the Local API

Three things that used to dangle (**Delete**, **Check network**, **Freeze**) now have
endpoints and are wired up: `DELETE /profiles/:id`, `POST /:id/netcheck`,
`POST /:id/freeze` / `/unfreeze`.

Delete is the only action with a confirmation box. Everything else can be fixed afterwards, so making people press
twice only annoys them; deletion cannot be undone, so the box must say clearly what is lost
and suggest ways to keep it (turn on `compress`, or clone first).

### App mode: `?app=1`

This page has a **fake** window frame (border, rounded corners, shadow, three traffic-light dots) because
the original mockup drew a window sitting on a desktop. Inside the Tauri shell the real macOS
frame is already there, and two stacked frames look terrible.

So the shell opens the page with `?app=1`, and a script line in `<head>` sets
`document.documentElement.dataset.shell = 'app'` **before painting**; set any later and
you see a flash of the fake frame before it disappears.

The rules for this mode live at the end of `src/components.css`, deliberately written **outside**
`@layer` so they beat Tailwind's utility classes: drop the `body` padding, make
`.spatial-window` `100vh` tall with no border, no radius and no shadow, hide the fake lights,
leave `padding-top: 34px` in the sidebar for macOS's real lights (the title bar is set to
`TitleBarStyle::Overlay`), and anchor the floating status bar with `position: fixed`.

When adding a new rule remember both modes: in the browser (`npm run ui`, with the fake
frame) and in the app (`?app=1`, without the fake frame).
