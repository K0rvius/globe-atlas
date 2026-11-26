// Fetch Wikipedia summaries for every country in Globe Atlas.
//
// Usage: node scripts/fetch-wiki-summaries.mjs
// Writes ../wiki-summaries.js — an ES module exporting WIKI_SUMMARIES,
// keyed by REST Countries name.common (the same key app.js uses for
// COUNTRY_INFO), so no lookup changes are needed in the app.
//
// Source: Wikipedia REST API, one sequential request per country with a
// polite delay and a descriptive User-Agent. Summaries are stored verbatim
// (plain-text extract, capped at ~600 chars at a sentence boundary) plus
// the article thumbnail and desktop URL. Text is CC BY-SA — the app shows
// an attribution link with every summary.

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { COUNTRY_INFO } from "../data.js";

const UA = "GlobeAtlas/0.2 (https://github.com/Popsicle7791/globe-atlas; contact via GitHub)";
const API = "https://en.wikipedia.org/api/rest_v1/page/summary/";
const DELAY_MS = 250; // ~4 requests/sec, well under the polite-use guidance
const MAX_CHARS = 600;

// Sovereign states (REST Countries common names) not covered by
// COUNTRY_INFO in data.js, so coverage grows beyond the current 113.
const EXTRA_COUNTRIES = [
  // Europe
  "Albania", "Andorra", "Bosnia and Herzegovina", "Cyprus", "Iceland",
  "Kosovo", "Liechtenstein", "Luxembourg", "Malta", "Moldova", "Monaco",
  "Montenegro", "North Macedonia", "San Marino", "Slovenia", "Vatican City",
  // Asia / Middle East
  "Bhutan", "Brunei", "Laos", "Maldives", "Palestine", "Syria", "Taiwan",
  "Timor-Leste",
  // Africa
  "Benin", "Botswana", "Burkina Faso", "Burundi", "Cabo Verde",
  "Central African Republic", "Chad", "Comoros", "Djibouti",
  "Equatorial Guinea", "Eritrea", "Gabon", "Gambia", "Guinea",
  "Guinea-Bissau", "Lesotho", "Liberia", "Malawi", "Mauritania",
  "Mauritius", "Namibia", "Republic of the Congo", "Rwanda",
  "São Tomé and Príncipe", "Seychelles", "Sierra Leone", "Somalia",
  "South Sudan", "Togo", "Western Sahara",
  // Americas
  "Antigua and Barbuda", "Bahamas", "Barbados", "Belize", "Costa Rica",
  "Dominica", "Dominican Republic", "El Salvador", "Grenada", "Guyana",
  "Haiti", "Jamaica", "Nicaragua", "Panama", "Saint Kitts and Nevis",
  "Saint Lucia", "Saint Vincent and the Grenadines", "Suriname",
  "Trinidad and Tobago", "Uruguay",
  // Oceania
  "Kiribati", "Marshall Islands", "Micronesia", "Nauru", "Palau", "Samoa",
  "Solomon Islands", "Tonga", "Tuvalu", "Vanuatu",
];

// Wikipedia article titles that differ from the REST Countries common name.
const TITLE_OVERRIDES = {
  "DR Congo": "Democratic Republic of the Congo",
  "Georgia": "Georgia (country)", // "Georgia" is now a disambiguation page
  "Ivory Coast": "Côte d'Ivoire",
  "Czechia": "Czech Republic",
  "Micronesia": "Federated States of Micronesia",
  "Gambia": "The Gambia",
  "Bahamas": "The Bahamas",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Cap an extract at ~max chars, cutting at a sentence boundary where possible.
function capExtract(text, max = MAX_CHARS) {
  const t = (text || "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const lastSentence = cut.lastIndexOf(". ");
  if (lastSentence > 200) return cut.slice(0, lastSentence + 1);
  return cut.trimEnd() + "…";
}

async function fetchSummary(title, attempt = 1) {
  const url = API + encodeURIComponent(title);
  let res;
  try {
    res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  } catch (e) {
    if (attempt < 2) { await sleep(1000); return fetchSummary(title, attempt + 1); }
    throw e;
  }
  if (res.status === 404) return { status: "missing" };
  if (res.status === 429 || res.status >= 500) {
    if (attempt < 2) { await sleep(2000); return fetchSummary(title, attempt + 1); }
    return { status: "error", detail: `HTTP ${res.status}` };
  }
  if (!res.ok) return { status: "error", detail: `HTTP ${res.status}` };
  const d = await res.json();
  if (d.type === "disambiguation") return { status: "disambiguation", detail: d.title };
  if (!d.extract) return { status: "missing", detail: "no extract" };
  return {
    status: "ok",
    text: capExtract(d.extract),
    thumb: d.thumbnail?.source || null,
    url: d.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    title: d.title,
  };
}

async function main() {
  const names = [...Object.keys(COUNTRY_INFO), ...EXTRA_COUNTRIES];
  const seen = new Set();
  const list = names.filter((n) => !seen.has(n) && seen.add(n));
  console.log(`Countries in data.js: ${Object.keys(COUNTRY_INFO).length}`);
  console.log(`Extra countries: ${EXTRA_COUNTRIES.length}`);
  console.log(`Total to fetch: ${list.length}\n`);

  const out = {};
  const missing = [];
  for (const name of list) {
    const title = TITLE_OVERRIDES[name] || name;
    let r;
    try {
      r = await fetchSummary(title);
    } catch (e) {
      r = { status: "error", detail: String(e?.message || e) };
    }
    if (r.status === "ok") {
      out[name] = { text: r.text, thumb: r.thumb, url: r.url };
      console.log(`ok              ${name} (${r.title})`);
    } else {
      missing.push({ name, title, status: r.status, detail: r.detail || "" });
      console.log(`${r.status.padEnd(15)} ${name} -> ${title}${r.detail ? ` (${r.detail})` : ""}`);
    }
    await sleep(DELAY_MS);
  }

  const stamp = new Date().toISOString().slice(0, 10);
  const header =
    `// Globe Atlas — Wikipedia country summaries (generated ${stamp}).\n` +
    `// Source: Wikipedia REST API (en.wikipedia.org/api/rest_v1/page/summary).\n` +
    `// Text is CC BY-SA; the app shows an attribution link with each summary.\n` +
    `// Regenerate with: node scripts/fetch-wiki-summaries.mjs\n` +
    `// Keyed by REST Countries name.common, matching data.js / app.js.\n\n`;
  const body = `export const WIKI_SUMMARIES = ${JSON.stringify(out, null, 2)};\n`;
  const outPath = join(dirname(fileURLToPath(import.meta.url)), "..", "wiki-summaries.js");
  writeFileSync(outPath, header + body, "utf8");

  console.log(`\nWrote ${outPath}`);
  console.log(`Total: ${list.length} · with summary: ${Object.keys(out).length} · missing: ${missing.length}`);
  if (missing.length) {
    console.log("Missing:");
    for (const m of missing) {
      console.log(`  - ${m.name} (${m.title}): ${m.status}${m.detail ? ` — ${m.detail}` : ""}`);
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
