# Globe Atlas — v0.2 Prototype

A dark-mode-only, sci-fi/fintech-styled interactive world atlas: a rotating 3D
Earth (or flat map) with clickable countries, city markers, live capital
weather + clocks, and a scrolling world-news ticker.

Built from a rough point-form idea — this is a working prototype to decide
direction, not a finished product.

## What's new in v0.2

- **Wikipedia country summaries** — every country card now shows a short
  overview (verbatim from Wikipedia, capped at ~600 characters) below the
  data fields, with the article's lead image at the top of the card when
  one exists, and a "Summary from Wikipedia (CC BY-SA)" attribution link.
  Summaries are baked into `wiki-summaries.js` at build time (197
  countries, including all 113 in the `data.js` dataset), so the app needs
  no extra runtime request. Regenerate with
  `node scripts/fetch-wiki-summaries.mjs`.

## Run it

No build step, no install. Either:

```bash
# option A — static server (recommended; avoids some browser file:// quirks)
cd globe-atlas
python3 -m http.server 8000
# open http://localhost:8000
```

or just open `index.html` directly in a browser (ES modules + CDN imports
work from `file://` in most browsers, but a static server is safer).

Internet is required: Three.js, country outlines, textures, and all data APIs
are loaded from CDNs / public APIs at runtime.

## What works

- **3D Earth** — night-earth texture, slow auto-rotation when idle, drag to
  rotate, scroll to zoom (OrbitControls). Starfield + faint atmosphere halo.
- **Country outlines** — world-atlas `countries-110m.json` + topojson-client,
  drawn as cyan lines on the sphere. Click a country (raycast → lat/lng →
  point-in-polygon) to open its info card.
- **Flat map toggle** — same outlines re-projected equirectangularly; camera
  re-frames, rotation locks, markers/cables/USSR overlay all have flat
  counterparts.
- **Country info card** — flag emoji, population, area, capital, largest city
  (when it isn't the capital), official language(s), system of government,
  primary religion(s), climate, a Wikipedia summary with lead image, and a
  collapsible **Rankings** section (GDP nominal, GDP per capita, literacy).
  Population/capital/languages/flag come live from
  [REST Countries](https://restcountries.com); government / religion /
  climate / GDP / literacy come from a static dataset in `data.js` covering
  ~100 countries (approximate 2023–24 figures — see below); the summary
  comes from `wiki-summaries.js` (197 countries, Wikipedia, CC BY-SA).
- **Capital weather + live clock** — capital geocoded via Open-Meteo's
  geocoding API, current weather from Open-Meteo (no API key), clock via
  `Intl.DateTimeFormat` with the capital's IANA timezone, ticking every second.
- **City markers** — ~40 largest cities (Wikipedia's list, metro populations)
  as clickable cyan dots. Non-capitals open a smaller city card (population,
  weather, local time); capitals open the full country card.
- **News ticker** — Reuters world-news RSS via the rss2json proxy, scrolling
  across the top. Falls back to cached placeholder headlines if the feed is
  unreachable.
- **Overlays (left panel)**
  - Wonders of the World — gold markers with labels (New 7 + Giza, Eiffel,
    Statue of Liberty, Sydney Opera House, Angkor Wat).
  - F1 venues — red markers with labels for all 24 rounds of the 2026
    calendar (including new Madrid Madring; Imola is out for 2026).
  - Colonized by — pick England / France / Netherlands / Germany / USA and
    matching countries highlight red. **Deliberately rough mapping** (see
    `COLONIZER_MAP` in `data.js`); several entries are debatable or
    tongue-in-cheek (e.g. USA colonizing Japan is post-war occupation, not
    colonization) — treat as a conversation starter, not history.
  - USSR borders — simplified red outline of the 1922–1991 borders (coarse
    hand-drawn polygon, not a survey).
  - Population density heatmap — country outlines (globe) and translucent
    fills (flat map) coloured by people/km² from live REST Countries
    population ÷ area, with a legend.
  - Submarine cables — tries to load a public cable GeoJSON at runtime (see
    below); if that fails, draws arcs for 12 famous cables (MAREA, Dunant,
    FASTER, SEA-ME-WE 3, 2Africa, EllaLink, Southern Cross, Curie, Hibernia
    Atlantic, TAT-14, FLAG, Asia-America Gateway).

## What's stubbed / fallback

- **Submarine cables (live source):** the prototype tries two candidate
  raw-GitHub URLs for a Telegeography cable GeoJSON. Neither is a confirmed
  stable public endpoint — if both 404/fail, it silently draws the 12
  fallback arcs and notes "cables: fallback arcs" in the status line. A real
  cable dataset (e.g. Telegeography's, or the `submarine-cable-map` GeoJSON
  if a stable URL is found) should replace `CABLE_GEOJSON_URLS` in `app.js`.
- **Country data:** government / religion / climate / GDP / literacy are
  hand-entered approximations in `data.js` (~100 countries). Countries
  outside the dataset show "—" for those fields. Poverty rate is not in the
  dataset at all (shows "—"). Population, capital, languages, flag, area
  are live from REST Countries.
- **Country outlines:** 110m resolution — coastlines/borders are simplified.
  Segments crossing the antimeridian (±180°) are skipped, so Russia, Fiji,
  and the USA (Alaska/Aleutians) have small gaps in their outlines.
- **USSR border:** a coarse hand-drawn polygon — shape is recognisable but
  not accurate.
- **Colonizer mapping:** rough and opinionated (see above).
- **News ticker:** depends on the free rss2json proxy (rate-limited); if it
  fails you get placeholder headlines.
- **City populations:** metro-area approximations from Wikipedia's list.
- **No mobile polish:** the layout works on small screens but the card
  overlays the bottom half; the panel is narrow. Fine for a prototype.

## Future work (from the original idea — NOT built)

- Playable livestream in the top third of a country's info card (live feeds
  geolocated near the capital — security/traffic cameras).
- Weather radar layer.
- Active-conflict mapping (needs a good OSINT source).

## Files

| File | What it is |
| --- | --- |
| `index.html` | Page shell, import map (Three.js 0.160.0 via jsdelivr), panel + card + ticker markup |
| `styles.css` | Dark sci-fi theme (cyan on near-black, monospace data) |
| `app.js` | All logic: scene, outlines, markers, clicks, cards, weather, ticker, overlays |
| `data.js` | Static datasets: country info, cities, wonders, F1 2026, colonizer map, USSR border, cable fallbacks |
| `wiki-summaries.js` | Generated Wikipedia summaries (197 countries) + thumbnails + article links |
| `scripts/fetch-wiki-summaries.mjs` | Regenerates `wiki-summaries.js` from the Wikipedia REST API |
| `README.md` | This file |

## Tech

- Three.js 0.160.0 (CDN import map), OrbitControls
- world-atlas `countries-110m.json` + topojson-client (CDN)
- Earth night texture from three-globe example images (jsdelivr)
- REST Countries v3.1 (no key), Open-Meteo geocoding + forecast (no key)
- Reuters world RSS via rss2json (no key, free tier)
