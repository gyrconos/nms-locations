#!/usr/bin/env node
/**
 * Builds locations/misc/nms-expeditions.json from the expedition data files in
 * cwmonkey/nms-expeditions (_includes/original/*_SEASON_DATA_CACHE.JSON).
 *
 *   node scripts/make-expedition-pois.mjs
 *
 * Pinned to one upstream commit. For every expedition version (original and
 * each redux) it emits a planet POI for the starting planet
 * (.UAOverrideValue) and for each rendezvous UA in
 * .ScanEventTable.Events[^SE_PARTY_PLANETn].UAsList. Most expeditions leave
 * UAsList empty (the game picks those rendezvous at runtime), so only some
 * rendezvous planets are known; EXTRA below adds some found elsewhere.
 * Locations on the same planet are merged into one POI, and every region
 * involved gets a region POI listing its expeditions.
 *
 * Some files store UAOverrideValue as a decimal number > 2^53, which JSON.parse
 * would round, so it is read from the raw text.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const COMMIT = '55d843d2b3fc4a004cfe770139ba77e07821d09f';
const BASE = `https://raw.githubusercontent.com/cwmonkey/nms-expeditions/${COMMIT}`;
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'locations', 'misc', 'nms-expeditions.json');

// Rendezvous planets that the upstream data leaves to the game (empty UAsList),
// added by hand to the collection; kept here so a rebuild doesn't drop them.
const EXTRA = {
  'E15_AQUARIUS_REDUX_2_SEASON_DATA_CACHE.JSON': [
    { label: 'Rendezvous 1', galaxy: 0, region: '025AF41F', system: '1CE', planet: 4 },
    { label: 'Rendezvous 2', galaxy: 0, region: '025AF41F', system: '139', planet: 2 },
    { label: 'Rendezvous 3', galaxy: 0, region: '025AF41F', system: '039', planet: 6 },
    { label: 'Rendezvous 4', galaxy: 0, region: '025AF41F', system: '0F8', planet: 5 },
    { label: 'Rendezvous 5', galaxy: 0, region: '025AF41F', system: '008', planet: 1 },
  ],
};

async function fetchText(path) {
  const res = await fetch(`${BASE}/${path}`);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.text();
}

const hex = (v, digits) => v.toString(16).toUpperCase().padStart(digits, '0');

// 64-bit universal address, hex digits high to low: P SSS GG YY ZZZ XXX
// (planet, system, galaxy, then the region YYZZZXXX)
// value: "0x…" or decimal (UAOverrideValue)
function decodeUA(value) {
  const ua = BigInt(value);
  return {
    galaxy: Number((ua >> 32n) & 0xFFn),
    region: hex(ua & 0xFFFFFFFFn, 8),
    system: hex((ua >> 40n) & 0xFFFn, 3),
    planet: Number((ua >> 52n) & 0xFn),
  };
}

// expedition display names and version files, from the upstream site data
const yml = await fetchText('_data/expeditions.yml');
const versions = [];
let current;
for (const line of yml.split('\n')) {
  const name = line.match(/^ {2}name: '(\d+): (.+)'/);
  if (name) current = { number: Number(name[1]), name: name[2] };
  const file = line.match(/json: (E\d\d_\w+?_(?:ORIGINAL|REDUX_(\d))_SEASON_DATA_CACHE\.JSON)\s*$/);
  if (file && current && !versions.some((v) => v.file === file[1]))
    versions.push({ ...current, file: file[1], redux: file[2] });
}

const locations = [];
for (const v of versions) {
  const expedition = `${v.number}: ${v.name}${v.redux ? ` (Redux ${v.redux})` : ''}`;
  const text = await fetchText(`_includes/original/${v.file}`);
  const start = text.match(/"UAOverrideValue"\s*:\s*"?(0x[0-9A-Fa-f]+|\d+)"?/);
  if (!start) throw new Error(`${v.file}: no UAOverrideValue`);
  locations.push({ expedition, label: 'Starting Planet', ...decodeUA(start[1]) });
  for (const event of JSON.parse(text).ScanEventTable?.Events ?? []) {
    const rdv = event.Name.match(/PARTY_PLANET(\d)/);
    const uas = [...new Set(event.UAsList ?? [])];
    if (uas.length && !rdv) throw new Error(`${v.file}: UA in non-rendezvous event ${event.Name}`);
    // UAsList entries are 16 hex digits without 0x, some all digits ("0030300002704046")
    for (const ua of uas) {
      if (!/^[0-9a-f]{16}$/i.test(ua)) throw new Error(`${v.file}: unexpected UA ${ua} in ${event.Name}`);
      locations.push({ expedition, label: `Rendezvous ${rdv[1]}`, ...decodeUA(`0x${ua}`) });
    }
  }
  for (const extra of EXTRA[v.file] ?? []) {
    if (locations.some((l) => l.expedition === expedition && l.label === extra.label))
      console.warn(`${v.file}: upstream now has ${extra.label}; remove it from EXTRA`);
    else locations.push({ expedition, ...extra });
  }
}
for (const file of Object.keys(EXTRA))
  if (!versions.some((v) => v.file === file)) throw new Error(`EXTRA: no expedition version ${file}`);

/** "Starting Planet", "Rendezvous 1", "Rendezvous 2", "Rendezvous 3" → "Starting Planet / Rendezvous 1-3" */
function joinLabels(labels) {
  const out = [];
  for (const label of labels) {
    const n = Number(label.match(/^Rendezvous (\d+)$/)?.[1]);
    const last = out.at(-1);
    if (n && last?.to === n - 1) last.to = n;
    else out.push(n ? { from: n, to: n } : { label });
  }
  return out.map((o) => o.label ?? `Rendezvous ${o.from}${o.to > o.from ? `-${o.to}` : ''}`).join(' / ');
}

const planets = new Map();
const regions = new Map();
for (const l of locations) {
  const planetKey = `${l.galaxy}:${l.region}:${l.system}:${l.planet}`;
  if (!planets.has(planetKey))
    planets.set(planetKey, { galaxy: l.galaxy, region: l.region, system: l.system, planet: l.planet, type: 'planet', labels: new Map() });
  const labels = planets.get(planetKey).labels;
  if (!labels.has(l.expedition)) labels.set(l.expedition, []);
  labels.get(l.expedition).push(l.label);
  const regionKey = `${l.galaxy}:${l.region}`;
  if (!regions.has(regionKey)) regions.set(regionKey, { galaxy: l.galaxy, region: l.region, expeditions: [] });
  const r = regions.get(regionKey);
  if (!r.expeditions.includes(l.expedition)) r.expeditions.push(l.expedition);
}

const pois = [
  ...[...regions.values()].map(({ expeditions, ...r }) => ({
    ...r, type: 'region',
    caption: `Expedition ${expeditions.join('; ')}`,
  })),
  // "Expedition 1: Pioneers - Starting Planet", or for several labels of one expedition
  // "Expedition 9: Utopia: Starting Planet / Rendezvous 1"
  ...[...planets.values()].map(({ labels, ...p }) => ({
    ...p,
    caption: [...labels].map(([e, l]) => l.length === 1
      ? `Expedition ${e} - ${l[0]}` : `Expedition ${e}: ${joinLabels(l)}`).join(' / '),
  })),
];

writeFileSync(OUT, '{\n  "$schema": "https://nmsgalaxymap.com/schema/poi-collection.schema.json",\n  "title": "Expeditions",\n  "description": "Start and rendezvous locations of past expeditions",\n  "points": [\n'
  + pois.map((p) => '  ' + JSON.stringify(p)).join(',\n') + '\n]\n}\n');
console.log(`${versions.length} expedition versions, ${locations.length} locations: ` +
  `wrote ${regions.size} region and ${planets.size} planet POIs to ${OUT}`);
