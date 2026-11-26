// Globe Atlas — rough prototype (v0.1).
// Plain Three.js + REST Countries + Open-Meteo + Reuters RSS (via rss2json).
// No build step: open index.html directly or serve the folder statically.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import * as topojson from "topojson-client";
import {
  NAME_ALIASES, COUNTRY_INFO, LARGEST_CITY, CITIES, WONDERS, F1_VENUES,
  COLONIZER_MAP, USSR_BORDER, CABLES_FALLBACK, DENSITY_BUCKETS,
} from "./data.js";
import { WIKI_SUMMARIES } from "./wiki-summaries.js";

// ---------------------------------------------------------------- constants
const R = 1; // globe radius
const FLAT_W = 4.8, FLAT_H = 2.4; // flat map plane size
const WORLD_ATLAS_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json";
const EARTH_NIGHT_URL = "https://cdn.jsdelivr.net/npm/three-globe/example/img/earth-night.jpg";
const EARTH_TOPO_URL = "https://cdn.jsdelivr.net/npm/three-globe/example/img/earth-topology.png";
const REST_ALL_URL = "https://restcountries.com/v3.1/all?fields=name,cca3,cca2,capital,population,languages,flags,area,latlng,timezones";
const REUTERS_RSS = "https://www.reuters.com/rssFeed/worldNews";
const RSS2JSON_URL = "https://api.rss2json.com/v1/api.json?rss_url=" + encodeURIComponent(REUTERS_RSS);
// Candidate public submarine-cable GeoJSON sources (may 404 — see README).
const CABLE_GEOJSON_URLS = [
  "https://raw.githubusercontent.com/telegeography/submarine-cable-map/main/cables.geojson",
  "https://raw.githubusercontent.com/telegeography/submarine-cable-map/master/cables.geojson",
];

// ---------------------------------------------------------------- dom
const $ = (id) => document.getElementById(id);
const statusEl = $("status"), cardEl = $("card"), cardBody = $("card-body");
const toastEl = $("toast");

// ---------------------------------------------------------------- state
let features = [];            // GeoJSON country features
const countryLines = new Map(); // rest-common-name -> { globe, flat, fill, feature }
const restByKey = new Map();  // lowercased name/official/cca3 -> REST record
let viewMode = "globe";       // "globe" | "flat"
let activeColonizer = "";
let densityOn = false;
let clockTimer = null, clockTz = null;

// ---------------------------------------------------------------- scene
const container = $("scene");
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x04060c);
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.1, 100);
camera.position.set(0, 0.4, 3.2);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
container.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 1.5;
controls.maxDistance = 6;
controls.autoRotate = true;
controls.autoRotateSpeed = 0.45;
let idleTimer = null;
controls.addEventListener("start", () => { controls.autoRotate = false; clearTimeout(idleTimer); });
controls.addEventListener("end", () => {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (viewMode === "globe") controls.autoRotate = true; }, 8000);
});

scene.add(new THREE.AmbientLight(0xffffff, 0.9));
const dirLight = new THREE.DirectionalLight(0xffffff, 1.4);
dirLight.position.set(3, 2, 4);
scene.add(dirLight);

// Starfield backdrop.
{
  const n = 1600, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const v = new THREE.Vector3().randomDirection().multiplyScalar(28 + Math.random() * 18);
    pos.set([v.x, v.y, v.z], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xaaccee, size: 0.05, sizeAttenuation: true, transparent: true, opacity: 0.8 })));
}

// ---------------------------------------------------------------- globe + flat groups
const globeGroup = new THREE.Group();
const flatGroup = new THREE.Group();
flatGroup.visible = false;
scene.add(globeGroup, flatGroup);

// Earth sphere (night texture; plain dark material until it loads).
const earthMat = new THREE.MeshPhongMaterial({ color: 0x0a1a2e, shininess: 8 });
const earthMesh = new THREE.Mesh(new THREE.SphereGeometry(R, 96, 96), earthMat);
globeGroup.add(earthMesh);
new THREE.TextureLoader().load(EARTH_NIGHT_URL, (t) => { earthMat.map = t; earthMat.color.set(0xffffff); earthMat.needsUpdate = true; });
new THREE.TextureLoader().load(EARTH_TOPO_URL, (t) => { earthMat.bumpMap = t; earthMat.bumpScale = 0.04; earthMat.needsUpdate = true; });
// Faint atmosphere halo.
globeGroup.add(new THREE.Mesh(
  new THREE.SphereGeometry(R * 1.03, 64, 64),
  new THREE.MeshBasicMaterial({ color: 0x1a5f8f, transparent: true, opacity: 0.18, side: THREE.BackSide, blending: THREE.AdditiveBlending }),
));

// ---------------------------------------------------------------- geo helpers
const rad = (d) => d * Math.PI / 180;
const deg = (r) => r * 180 / Math.PI;

function latLngToVec3(lat, lng, r = R) {
  const phi = rad(90 - lat), theta = rad(lng + 180);
  return new THREE.Vector3(-r * Math.sin(phi) * Math.cos(theta), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(theta));
}
function vec3ToLatLng(v) {
  const r = v.length();
  const phi = Math.acos(THREE.MathUtils.clamp(v.y / r, -1, 1));
  const theta = Math.atan2(v.z, -v.x);
  let lng = deg(theta) - 180;
  if (lng > 180) lng -= 360; if (lng < -180) lng += 360;
  return { lat: 90 - deg(phi), lng };
}
function flatXY(lat, lng) { return [lng / 180 * (FLAT_W / 2), lat / 90 * (FLAT_H / 2)]; }

// Great-circle interpolation between two lat/lng points (for cable arcs).
function arcPoints(lat1, lng1, lat2, lng2, r = R * 1.006, steps = 48) {
  const a = latLngToVec3(lat1, lng1, 1), b = latLngToVec3(lat2, lng2, 1);
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    // slerp
    const ang = a.angleTo(b);
    const s = Math.sin(ang);
    const v = s < 1e-6 ? a.clone() : a.clone().multiplyScalar(Math.sin((1 - t) * ang) / s).add(b.clone().multiplyScalar(Math.sin(t * ang) / s));
    pts.push(v.multiplyScalar(r));
  }
  return pts;
}

// Point-in-polygon (ray casting) on lon/lat. Handles antimeridian by shifting
// ring longitudes into the point's ±180° window. Returns true if inside.
function pointInRing(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = shiftLng(ring[i][0], lng), yi = ring[i][1];
    const xj = shiftLng(ring[j][0], lng), yj = ring[j][1];
    if (((yi > lat) !== (yj > lat)) && (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}
function shiftLng(l, ref) { while (l - ref > 180) l -= 360; while (l - ref < -180) l += 360; return l; }
function pointInFeature(lng, lat, feature) {
  const g = feature.geometry;
  if (!g) return false;
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  for (const poly of polys) {
    if (poly.length && pointInRing(lng, lat, poly[0])) return true; // outer ring only
  }
  return false;
}
function findCountry(lng, lat) {
  for (const f of features) if (pointInFeature(lng, lat, f)) return f;
  return null;
}

// ---------------------------------------------------------------- country outlines
function lineSegmentsFromRings(rings, project, r = R * 1.001) {
  const pos = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) {
      const [lng1, lat1] = ring[i], [lng2, lat2] = ring[i + 1];
      if (Math.abs(lng2 - lng1) > 180) continue; // skip antimeridian jumps
      const a = project(lat1, lng1, r), b = project(lat2, lng2, r);
      pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

async function loadCountries() {
  statusEl.textContent = "Loading country outlines…";
  const topo = await (await fetch(WORLD_ATLAS_URL)).json();
  const geo = topojson.feature(topo, topo.objects.countries);
  features = geo.features;

  for (const f of features) {
    const name = f.properties.name;
    const restName = NAME_ALIASES[name] ?? name; // null => no REST match
    const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates]
      : f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : [];
    const rings = polys.flat();

    const globeMat = new THREE.LineBasicMaterial({ color: 0x35c8ff, transparent: true, opacity: 0.6 });
    const globeLine = new THREE.LineSegments(lineSegmentsFromRings(rings, (la, lo, r) => latLngToVec3(la, lo, r)), globeMat);
    globeGroup.add(globeLine);

    const flatMat = new THREE.LineBasicMaterial({ color: 0x35c8ff, transparent: true, opacity: 0.6 });
    const flatLine = new THREE.LineSegments(
      lineSegmentsFromRings(rings, (la, lo) => { const [x, y] = flatXY(la, lo); return new THREE.Vector3(x, y, 0); }),
      flatMat);
    flatGroup.add(flatLine);

    // Translucent flat fill (only shown with the density heatmap on).
    let fill = null;
    if (polys.length) {
      const shape = new THREE.Shape();
      polys[0][0].forEach(([lo, la], i) => {
        const [x, y] = flatXY(la, lo);
        i === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y);
      });
      fill = new THREE.Mesh(
        new THREE.ShapeGeometry(shape),
        new THREE.MeshBasicMaterial({ color: 0x2ecc71, transparent: true, opacity: 0.3, depthWrite: false }),
      );
      fill.position.z = -0.02;
      fill.visible = false;
      flatGroup.add(fill);
    }

    if (restName) countryLines.set(restName, { globe: globeLine, flat: flatLine, fill, feature: f });
  }
  statusEl.textContent = `Countries loaded: ${features.length}`;
}

// ---------------------------------------------------------------- markers
// Each marker set gets a globe group + a flat group so toggling works in both views.
const markerSets = {}; // key -> { globe: Group, flat: Group, meshes: Mesh[] }
const clickableMeshes = []; // globe-mode raycast targets
const clickableFlatMeshes = [];

function makeLabelSprite(text, color = "#00e5ff") {
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d");
  ctx.font = "600 26px monospace";
  const w = Math.ceil(ctx.measureText(text).width) + 20;
  c.width = w; c.height = 40;
  const ctx2 = c.getContext("2d");
  ctx2.font = "600 26px monospace";
  ctx2.fillStyle = color;
  ctx2.fillText(text, 10, 29);
  const tex = new THREE.CanvasTexture(c);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  sp.scale.set(0.28 * (w / 100), 0.07, 1);
  return sp;
}

function buildMarkerSet(key, items, { color, radius, label = false, labelColor }) {
  const gGroup = new THREE.Group(), fGroup = new THREE.Group();
  const meshes = [], flatMeshes = [];
  const geo = new THREE.SphereGeometry(radius, 10, 10);
  const mat = new THREE.MeshBasicMaterial({ color });
  for (const it of items) {
    const m = new THREE.Mesh(geo, mat);
    m.position.copy(latLngToVec3(it.lat, it.lng, R * 1.008));
    m.userData = { kind: key, item: it };
    gGroup.add(m); meshes.push(m); clickableMeshes.push(m);
    if (label) {
      const sp = makeLabelSprite(it.name || it.circuit || it.gp, labelColor || "#ffffff");
      sp.position.copy(latLngToVec3(it.lat, it.lng, R * 1.03));
      gGroup.add(sp);
    }
    const fm = new THREE.Mesh(geo, mat);
    const [x, y] = flatXY(it.lat, it.lng);
    fm.position.set(x, y, 0.01);
    fm.userData = { kind: key, item: it };
    fGroup.add(fm); flatMeshes.push(fm); clickableFlatMeshes.push(fm);
    if (label) {
      const sp = makeLabelSprite(it.name || it.circuit || it.gp, labelColor || "#ffffff");
      sp.position.set(x, y + 0.05, 0.01);
      fGroup.add(sp);
    }
  }
  globeGroup.add(gGroup); flatGroup.add(fGroup);
  markerSets[key] = { globe: gGroup, flat: fGroup, meshes, flatMeshes };
  return markerSets[key];
}

// ---------------------------------------------------------------- submarine cables
const cableGlobeGroup = new THREE.Group(), cableFlatGroup = new THREE.Group();
cableGlobeGroup.visible = cableFlatGroup.visible = false;
globeGroup.add(cableGlobeGroup); flatGroup.add(cableFlatGroup);
let cablesLive = false;

function drawCableLineString(coords) {
  // coords: array of [lng, lat]. Globe: great-circle arcs between points.
  const gPts = [];
  for (let i = 0; i < coords.length - 1; i++) {
    const [lo1, la1] = coords[i], [lo2, la2] = coords[i + 1];
    if (Math.abs(lo2 - lo1) > 180) continue;
    gPts.push(...arcPoints(la1, lo1, la2, lo2, R * 1.006, 12));
  }
  if (gPts.length > 1) {
    const g = new THREE.BufferGeometry().setFromPoints(gPts);
    cableGlobeGroup.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0x9d7bff, transparent: true, opacity: 0.75 })));
  }
  const fPts = coords.filter(([lo], i, a) => i === 0 || Math.abs(lo - a[i - 1][0]) <= 180)
    .map(([lo, la]) => { const [x, y] = flatXY(la, lo); return new THREE.Vector3(x, y, 0.01); });
  if (fPts.length > 1) {
    const g = new THREE.BufferGeometry().setFromPoints(fPts);
    cableFlatGroup.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0x9d7bff, transparent: true, opacity: 0.75 })));
  }
}

async function loadCables() {
  // Try live public GeoJSON first; fall back to famous named cables.
  for (const url of CABLE_GEOJSON_URLS) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const gj = await res.json();
      const feats = gj.features || [];
      let drawn = 0;
      for (const f of feats) {
        const g = f.geometry;
        if (!g) continue;
        if (g.type === "LineString") { drawCableLineString(g.coordinates); drawn++; }
        else if (g.type === "MultiLineString") for (const ls of g.coordinates) { drawCableLineString(ls); drawn++; }
      }
      if (drawn) { cablesLive = true; statusEl.textContent += " · cables: live GeoJSON"; return; }
    } catch { /* try next URL, then fallback */ }
  }
  for (const [, a, b] of CABLES_FALLBACK) drawCableLineString([[a[1], a[0]], [b[1], b[0]]]);
  statusEl.textContent += " · cables: fallback arcs (live source unavailable)";
}

// ---------------------------------------------------------------- REST Countries
async function loadRestCountries() {
  try {
    const list = await (await fetch(REST_ALL_URL)).json();
    for (const c of list) {
      restByKey.set(c.name.common.toLowerCase(), c);
      if (c.name.official) restByKey.set(c.name.official.toLowerCase(), c);
      if (c.cca3) restByKey.set(c.cca3.toLowerCase(), c);
    }
    statusEl.textContent += ` · REST Countries: ${list.length} records`;
  } catch (e) {
    statusEl.textContent += " · REST Countries FAILED (offline?)";
  }
}
function restLookup(restName) { return restByKey.get((restName || "").toLowerCase()) || null; }

// ---------------------------------------------------------------- Open-Meteo weather
const WMO = {
  0: "Clear sky", 1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast",
  45: "Fog", 48: "Depositing rime fog", 51: "Light drizzle", 53: "Drizzle", 55: "Dense drizzle",
  61: "Slight rain", 63: "Rain", 65: "Heavy rain", 66: "Freezing rain", 67: "Freezing rain",
  71: "Slight snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains",
  80: "Slight rain showers", 81: "Rain showers", 82: "Violent rain showers",
  85: "Snow showers", 86: "Heavy snow showers", 95: "Thunderstorm", 96: "Thunderstorm + hail", 99: "Thunderstorm + hail",
};
async function fetchWeather(lat, lng) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&timezone=auto`;
  const d = await (await fetch(url)).json();
  const c = d.current || {};
  return { temp: c.temperature_2m, humidity: c.relative_humidity_2m, code: c.weather_code, wind: c.wind_speed_10m, timezone: d.timezone };
}
async function geocodeCapital(capital, countryCode) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(capital)}&count=1&language=en&format=json${countryCode ? `&countryCode=${countryCode}` : ""}`;
  const d = await (await fetch(url)).json();
  return (d.results && d.results[0]) || null;
}

// ---------------------------------------------------------------- info card
let currentCard = null; // { type: "country"|"city"|"place", ... }

function showToast(msg, ms = 3500) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { toastEl.hidden = true; }, ms);
}
function closeCard() {
  cardEl.hidden = true;
  currentCard = null;
  if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
  clockTz = null;
}
$("card-close").addEventListener("click", closeCard);

function startClock(tz, el) {
  if (clockTimer) clearInterval(clockTimer);
  clockTz = tz;
  const tick = () => {
    try {
      el.textContent = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
      }).format(new Date());
    } catch { el.textContent = "—"; }
  };
  tick();
  clockTimer = setInterval(tick, 1000);
}

function fmtNum(n) { return n == null ? "—" : n.toLocaleString("en-CA"); }
function fmtGdp(bn) {
  if (bn == null) return "—";
  return bn >= 1000 ? `$${(bn / 1000).toFixed(2)}T` : `$${bn}B`;
}

function openCountryCard(feature) {
  const restName = NAME_ALIASES[feature.properties.name] ?? feature.properties.name;
  const rec = restLookup(restName);
  const info = COUNTRY_INFO[restName];
  const wiki = WIKI_SUMMARIES[restName];
  const capital = rec?.capital?.[0];
  const largest = LARGEST_CITY[restName];
  const langs = rec?.languages ? Object.values(rec.languages).join(", ") : "—";

  cardBody.innerHTML = `
    ${wiki?.thumb ? `<img class="wiki-thumb" src="${escapeHtml(wiki.thumb)}" alt="${escapeHtml(rec?.name?.common || feature.properties.name)} — image from Wikipedia" loading="lazy">` : ""}
    <div class="card-flag">${rec?.flag || "🏳️"}</div>
    <h2 class="card-title">${rec?.name?.common || feature.properties.name}</h2>
    <div class="card-sub">${[rec?.region, rec?.subregion].filter(Boolean).join(" · ") || "—"}</div>
    <div class="card-grid">
      <div class="card-field"><div class="k">Population</div><div class="v">${fmtNum(rec?.population)}</div></div>
      <div class="card-field"><div class="k">Area</div><div class="v">${rec?.area ? fmtNum(rec.area) + " km²" : "—"}</div></div>
      <div class="card-field"><div class="k">Capital</div><div class="v">${capital || "—"}</div></div>
      ${largest && largest.name !== capital ? `<div class="card-field"><div class="k">Largest city</div><div class="v">${largest.name} · ~${largest.pop}M</div></div>` : ""}
      <div class="card-field wide"><div class="k">Official language(s)</div><div class="v">${langs}</div></div>
      <div class="card-field wide"><div class="k">System of government</div><div class="v">${info?.gov || "—"}</div></div>
      <div class="card-field wide"><div class="k">Primary religion(s)</div><div class="v">${info?.religion || "—"}</div></div>
      <div class="card-field wide"><div class="k">Climate</div><div class="v">${info?.climate || "—"}</div></div>
    </div>
    ${wiki ? `
    <div class="wiki-summary">
      <div class="k">About</div>
      <p>${escapeHtml(wiki.text)}</p>
      <div class="wiki-attr"><a href="${escapeHtml(wiki.url)}" target="_blank" rel="noopener">Summary from Wikipedia (CC BY-SA) ↗</a></div>
    </div>` : ""}
    ${capital ? `
    <div class="weather-box" id="wx-box">⌛ Loading weather in ${capital}…</div>
    <div class="clock-box"><div class="k">TIME IN ${capital.toUpperCase()}</div><div class="clock" id="clock">--:--:--</div></div>` : ""}
    <details class="rankings"><summary>▸ RANKINGS</summary>
      <div class="rank-row"><span>GDP (nominal)</span><span class="rv">${info ? fmtGdp(info.gdp) : "—"}</span></div>
      <div class="rank-row"><span>GDP per capita</span><span class="rv">${info ? "$" + fmtNum(info.gdpPc) : "—"}</span></div>
      <div class="rank-row"><span>Literacy rate</span><span class="rv">${info ? info.literacy + "%" : "—"}</span></div>
      <div class="rank-row"><span>Poverty rate</span><span class="rv">— (not in dataset)</span></div>
    </details>
    <p class="card-note">GDP / literacy figures are approximate (2023–24). “—” means no data in the prototype dataset.</p>`;
  cardEl.hidden = false;
  currentCard = { type: "country", name: restName };

  // Weather + clock for the capital (Open-Meteo, no key).
  if (capital) {
    (async () => {
      const wxBox = $("wx-box"), clockEl = $("clock");
      try {
        const geo = await geocodeCapital(capital, rec?.cca2);
        const lat = geo?.latitude, lng = geo?.longitude;
        if (lat == null) throw new Error("geocode failed");
        const w = await fetchWeather(lat, lng);
        wxBox.innerHTML = `<span class="wx-temp">${w.temp ?? "—"}°C</span> &nbsp;${WMO[w.code] || "—"}<br>
          Humidity ${w.humidity ?? "—"}% · Wind ${w.wind ?? "—"} km/h<br>
          <span style="color:var(--muted)">Open-Meteo · ${capital}</span>`;
        if (w.timezone && clockEl) startClock(w.timezone, clockEl);
      } catch {
        if (wxBox) wxBox.textContent = `Weather unavailable for ${capital}.`;
      }
    })();
  }
}

function openCityCard(city) {
  cardBody.innerHTML = `
    <h2 class="card-title">${city.name}</h2>
    <div class="card-sub">${city.country.toUpperCase()} · ${city.capital ? "CAPITAL CITY" : "MAJOR CITY"}</div>
    <div class="card-grid">
      <div class="card-field"><div class="k">Metro population</div><div class="v">~${city.pop}M</div></div>
      <div class="card-field"><div class="k">Coordinates</div><div class="v">${city.lat.toFixed(2)}°, ${city.lng.toFixed(2)}°</div></div>
    </div>
    <div class="weather-box" id="wx-box">⌛ Loading weather…</div>
    <div class="clock-box"><div class="k">LOCAL TIME</div><div class="clock" id="clock">--:--:--</div></div>
    <p class="card-note">Population is the metro-area figure from Wikipedia's list of largest cities (approximate).</p>`;
  cardEl.hidden = false;
  currentCard = { type: "city", name: city.name };
  (async () => {
    const wxBox = $("wx-box"), clockEl = $("clock");
    try {
      const w = await fetchWeather(city.lat, city.lng);
      wxBox.innerHTML = `<span class="wx-temp">${w.temp ?? "—"}°C</span> &nbsp;${WMO[w.code] || "—"}<br>
        Humidity ${w.humidity ?? "—"}% · Wind ${w.wind ?? "—"} km/h<br>
        <span style="color:var(--muted)">Open-Meteo · ${city.name}</span>`;
      if (w.timezone && clockEl) startClock(w.timezone, clockEl);
    } catch {
      if (wxBox) wxBox.textContent = "Weather unavailable.";
    }
  })();
}

function openPlaceCard(title, sub, note) {
  cardBody.innerHTML = `
    <h2 class="card-title">${title}</h2>
    <div class="card-sub">${sub}</div>
    <p class="card-note" style="font-size:13px;color:var(--text);margin-top:14px;">${note}</p>`;
  cardEl.hidden = false;
  currentCard = { type: "place", name: title };
}

// ---------------------------------------------------------------- clicking
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let downX = 0, downY = 0;

function setPointer(e) {
  pointer.x = (e.clientX / innerWidth) * 2 - 1;
  pointer.y = -(e.clientY / innerHeight) * 2 + 1;
}

renderer.domElement.addEventListener("pointerdown", (e) => { downX = e.clientX; downY = e.clientY; });
renderer.domElement.addEventListener("pointerup", (e) => {
  if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return; // it was a drag
  handleClick(e);
});

function handleClick(e) {
  setPointer(e);
  raycaster.setFromCamera(pointer, camera);

  // 1) Markers first (cities / wonders / F1).
  const targets = viewMode === "globe" ? clickableMeshes : clickableFlatMeshes;
  const visibleTargets = targets.filter((m) => {
    // only raycast markers whose set is currently shown
    const set = markerSets[m.userData.kind];
    return set && ((viewMode === "globe" ? set.globe.visible : set.flat.visible));
  });
  const hits = raycaster.intersectObjects(visibleTargets, false);
  if (hits.length) {
    const { kind, item } = hits[0].object.userData;
    if (kind === "cities") {
      // Capitals open the country card; other cities get a city card.
      if (item.capital) {
        const f = features.find((x) => (NAME_ALIASES[x.properties.name] ?? x.properties.name) === item.country);
        if (f) openCountryCard(f); else openCityCard(item);
      } else openCityCard(item);
    } else if (kind === "wonders") {
      openPlaceCard(item.name, "WONDER OF THE WORLD · " + item.place.toUpperCase(), item.note);
    } else if (kind === "f1") {
      openPlaceCard(item.circuit, item.gp.toUpperCase() + " · " + item.place.toUpperCase(), "2026 Formula 1 calendar venue.");
    }
    return;
  }

  // 2) Country under the cursor.
  let ll = null;
  if (viewMode === "globe") {
    const hit = raycaster.intersectObject(earthMesh, false)[0];
    if (!hit) return;
    ll = vec3ToLatLng(globeGroup.worldToLocal(hit.point.clone()));
  } else {
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    const p = new THREE.Vector3();
    if (!raycaster.ray.intersectPlane(plane, p)) return;
    ll = { lat: p.y / (FLAT_H / 2) * 90, lng: p.x / (FLAT_W / 2) * 180 };
  }
  const f = findCountry(ll.lng, ll.lat);
  if (f) openCountryCard(f);
  else showToast("Open ocean — no country data here.");
}

// ---------------------------------------------------------------- view toggle
function setView(mode) {
  viewMode = mode;
  globeGroup.visible = mode === "globe";
  flatGroup.visible = mode === "flat";
  $("btn-globe").classList.toggle("active", mode === "globe");
  $("btn-flat").classList.toggle("active", mode === "flat");
  if (mode === "flat") {
    controls.autoRotate = false;
    controls.enableRotate = false;
    camera.position.set(0, 0, 3.4);
    controls.target.set(0, 0, 0);
  } else {
    controls.enableRotate = true;
    camera.position.set(0, 0.4, 3.2);
    controls.target.set(0, 0, 0);
    controls.autoRotate = true;
  }
  controls.update();
}
$("btn-globe").addEventListener("click", () => setView("globe"));
$("btn-flat").addEventListener("click", () => setView("flat"));

// ---------------------------------------------------------------- overlays
function setMarkerSetVisible(key, on) {
  const s = markerSets[key];
  if (!s) return;
  s.globe.visible = on;
  s.flat.visible = on;
}
$("tgl-cities").addEventListener("change", (e) => setMarkerSetVisible("cities", e.target.checked));
$("tgl-wonders").addEventListener("change", (e) => setMarkerSetVisible("wonders", e.target.checked));
$("tgl-f1").addEventListener("change", (e) => setMarkerSetVisible("f1", e.target.checked));
$("tgl-cables").addEventListener("change", (e) => {
  cableGlobeGroup.visible = e.target.checked;
  cableFlatGroup.visible = e.target.checked;
});

// USSR borders overlay.
let ussrGlobe = null, ussrFlat = null;
function buildUssr() {
  const gPts = USSR_BORDER.map(([lo, la]) => latLngToVec3(la, lo, R * 1.004));
  gPts.push(gPts[0].clone());
  ussrGlobe = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(gPts),
    new THREE.LineBasicMaterial({ color: 0xff5555, transparent: true, opacity: 0.9 }),
  );
  ussrGlobe.visible = false;
  globeGroup.add(ussrGlobe);
  const fPts = USSR_BORDER.map(([lo, la]) => { const [x, y] = flatXY(la, lo); return new THREE.Vector3(x, y, 0.02); });
  fPts.push(fPts[0].clone());
  ussrFlat = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(fPts),
    new THREE.LineBasicMaterial({ color: 0xff5555, transparent: true, opacity: 0.9 }),
  );
  ussrFlat.visible = false;
  flatGroup.add(ussrFlat);
}
$("tgl-ussr").addEventListener("change", (e) => {
  if (ussrGlobe) ussrGlobe.visible = e.target.checked;
  if (ussrFlat) ussrFlat.visible = e.target.checked;
});

// Population density heatmap.
function densityColor(d) {
  for (const b of DENSITY_BUCKETS) if (d <= b.max) return b.color;
  return 0xd73027;
}
function applyHighlight() {
  for (const [name, entry] of countryLines) {
    const rec = restLookup(name);
    const density = rec && rec.area ? rec.population / rec.area : null;
    let color = 0x35c8ff, opacity = 0.6;
    if (activeColonizer && (COLONIZER_MAP[activeColonizer] || []).includes(name)) {
      color = 0xff3b4e; opacity = 1;
    } else if (densityOn && density != null) {
      color = densityColor(density); opacity = 0.95;
    } else if (activeColonizer) {
      opacity = 0.18; // dim non-matching countries
    }
    entry.globe.material.color.setHex(color);
    entry.globe.material.opacity = opacity;
    entry.flat.material.color.setHex(color);
    entry.flat.material.opacity = opacity;
    if (entry.fill) {
      entry.fill.visible = densityOn && density != null;
      if (entry.fill.visible) entry.fill.material.color.setHex(densityColor(density));
    }
  }
}
$("sel-colonizer").addEventListener("change", (e) => {
  activeColonizer = e.target.value;
  applyHighlight();
  if (activeColonizer) showToast(`Highlighting countries colonized by ${e.target.selectedOptions[0].text}.`);
});
$("tgl-density").addEventListener("change", (e) => {
  densityOn = e.target.checked;
  $("density-legend").hidden = !densityOn;
  applyHighlight();
});

// ---------------------------------------------------------------- news ticker
const FALLBACK_NEWS = [
  "Reuters world wire unreachable — showing cached headlines.",
  "Globe Atlas prototype v0.1 is live.",
  "Tip: click any country for its dossier, or toggle F1 venues and wonders from the left panel.",
];
async function loadNews() {
  const track = $("ticker-track");
  let items = [];
  try {
    const d = await (await fetch(RSS2JSON_URL)).json();
    items = (d.items || []).slice(0, 12).map((i) => ({ title: i.title, link: i.link }));
    if (!items.length) throw new Error("empty feed");
    $("ticker-source").textContent = "REUTERS · WORLD";
  } catch {
    items = FALLBACK_NEWS.map((t) => ({ title: t, link: null }));
    $("ticker-source").textContent = "REUTERS · OFFLINE — CACHED";
  }
  const html = items.map((i) =>
    i.link
      ? `<span class="ticker-item"><span class="dot">◆</span><a href="${i.link}" target="_blank" rel="noopener">${escapeHtml(i.title)}</a></span>`
      : `<span class="ticker-item"><span class="dot">◆</span>${escapeHtml(i.title)}</span>`,
  ).join("");
  track.innerHTML = html + html; // duplicated for a seamless loop
}
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---------------------------------------------------------------- resize + loop
addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}

// ---------------------------------------------------------------- boot
(async function init() {
  buildMarkerSet("cities", CITIES, { color: 0x00e5ff, radius: 0.009 });
  buildMarkerSet("wonders", WONDERS, { color: 0xffd166, radius: 0.013, label: true, labelColor: "#ffd166" });
  buildMarkerSet("f1", F1_VENUES, { color: 0xff3b4e, radius: 0.013, label: true, labelColor: "#ff8a94" });
  setMarkerSetVisible("wonders", false);
  setMarkerSetVisible("f1", false);
  buildUssr();
  await Promise.all([
    loadCountries(),
    loadRestCountries(),
    loadCables(),
    loadNews(),
  ]);
  applyHighlight();
  animate();
  statusEl.textContent += " · ready — click a country";
})().catch((e) => {
  statusEl.textContent = "Boot failed: " + e.message;
  console.error(e);
});
