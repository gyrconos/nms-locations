#!/usr/bin/env node
/**
 * Builds the Galactic Hub POI collections from the Galactic Hub wiki
 * (https://nmsgalactichub.miraheze.org/), one per hub:
 *   euclid     locations/communities/nms-galactic-hub-euclid.json     (Galactic_Hub_Project)
 *   calypso    locations/communities/nms-galactic-hub-calypso.json    (Galactic_Hub_Calypso)
 *   eissentam  locations/communities/nms-galactic-hub-eissentam.json  (Galactic_Hub_Eissentam)
 *
 *   node scripts/make-galactic-hub-pois.mjs [euclid|calypso|eissentam ...]   (default: all)
 *
 * Run it again whenever the wiki changes. For each hub it reads, through the MediaWiki API:
 * - the regions the hub occupies: the table in its regions template (Template:Hub_Regions,
 *   Template:Hub_Regions_Calypso, ...; what the Regions Occupied section of the hub's main
 *   page shows), one region POI per row (caption "HUBn <region name>", url the region's
 *   page). The address comes from the row's glyphs (its coordinates column has been wrong).
 * - the documented systems, planets and moons of those regions: the wiki's Cargo tables
 *   Systems, Planets and Moons (filled by the infoboxes of the system/planet/moon pages;
 *   the region pages list them from there too). One POI per page, its name as the caption
 *   and the page as the url. Planets and moons are both `planet` POIs (the P glyph is the index).
 *
 * Addresses come from the page's glyphs (P SSS YY ZZZ XXX); a system without glyphs falls
 * back to its coordinates (XXXX:YYYY:ZZZZ:SSSS). Pages of another galaxy, user pages and
 * pages whose address is missing, unreadable or outside the hub's regions are skipped and
 * listed. Pages for the same place are merged (captions joined, the first page is the url),
 * except that when only one of two such pages has coordinates naming the same system as the
 * glyphs, the other is taken to have copied its glyphs and is skipped.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WIKI = 'https://nmsgalactichub.miraheze.org';
const API = `${WIKI}/w/api.php`;
const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'locations', 'communities');
const HEADERS = { 'User-Agent': 'NMS-POI-script/1.0' };

const HUBS = {
  euclid: { galaxy: 0, galaxyName: 'Euclid', mainPage: 'Galactic_Hub_Project', template: 'Hub Regions' },
  calypso: { galaxy: 2, galaxyName: 'Calypso', mainPage: 'Galactic_Hub_Calypso', template: 'Hub Regions Calypso' },
  eissentam: { galaxy: 9, galaxyName: 'Eissentam', mainPage: 'Galactic_Hub_Eissentam', template: 'Hub Regions Eissentam' },
};

async function api(params) {
  const url = `${API}?${new URLSearchParams({ format: 'json', formatversion: '2', ...params })}`;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { headers: HEADERS });
    if (res.ok) {
      const json = await res.json();
      if (json.error) throw new Error(`${params.action}: ${json.error.code}: ${json.error.info}`);
      return json;
    }
    if (attempt >= 3 || res.status < 500 && res.status !== 429) throw new Error(`${url}: HTTP ${res.status}`);
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}

const wikitext = async (page) => (await api({ action: 'parse', page, prop: 'wikitext' })).parse.wikitext;

/** All rows of a Cargo query, in pages of 500. */
async function cargo(table, fields, where) {
  const rows = [];
  for (let offset = 0; ; offset += 500) {
    const json = await api({ action: 'cargoquery', tables: table, fields, where, limit: '500', offset: String(offset) });
    const page = (json.cargoquery ?? []).map((r) => r.title);
    rows.push(...page);
    if (page.length < 500) return rows;
  }
}

/** Link to a wiki page; percent-encodes everything the schema's url pattern (or a strict reader) might refuse. */
const pageURL = (title) => `${WIKI}/wiki/${encodeURIComponent(title.replace(/ /g, '_'))
  .replace(/%2F/g, '/').replace(/%3A/g, ':').replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

/** HTML entities the wiki leaves in Cargo values. */
const unescape = (s) => s.replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();

/** 12 glyphs P SSS YY ZZZ XXX → { region, system, planet }, or undefined. */
function fromGlyphs(glyphs) {
  const g = (glyphs ?? '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  if (g.length !== 12) return undefined;
  return { planet: parseInt(g[0], 16), system: g.slice(1, 4), region: g.slice(4) };
}

/** Galactic coordinates XXXX:YYYY:ZZZZ:SSSS → { region, system }, or undefined. */
function fromCoordinates(coordinates) {
  const m = (coordinates ?? '').trim().match(/^([0-9A-F]{4}):([0-9A-F]{4}):([0-9A-F]{4}):([0-9A-F]{4})$/i);
  if (!m) return undefined;
  const [x, y, z, s] = m.slice(1).map((v) => parseInt(v, 16));
  if (x > 0xFFF || y > 0xFF || z > 0xFFF || s > 0xFFF) return undefined;
  const hex = (v, n) => v.toString(16).toUpperCase().padStart(n, '0');
  return {
    region: hex((y + 0x81) & 0xFF, 2) + hex((z + 0x801) & 0xFFF, 3) + hex((x + 0x801) & 0xFFF, 3),
    system: hex(s, 3),
  };
}

async function makeHub(id, { galaxy, galaxyName, mainPage, template }) {
  const out = join(OUT_DIR, `nms-galactic-hub-${id}.json`);
  const log = (msg) => console.log(`[${id}] ${msg}`);

  // --- regions: the table of the regions template, transcluded by the main page ---
  const mainText = await wikitext(mainPage);
  if (!new RegExp(`\\{\\{\\s*${template.replace(/ /g, '[ _]')}\\s*\\}\\}`, 'i').test(mainText))
    log(`warning: ${mainPage} no longer transcludes {{${template}}}; check its Regions Occupied section`);
  const regionRows = (await wikitext(`Template:${template}`)).split(/^\|-\s*$/m)
    .map((row) => row.match(/^\|\s*'''(\d+)'''\s*\n\|\s*\[\[([^\]|]+)(?:\|[^\]]*)?\]\]\s*\n\|\s*([^\n]*)\n\|\s*\{\{Gl\/Small\|([0-9A-Fa-f]{12})\}\}/im))
    .filter(Boolean);
  if (regionRows.length === 0) throw new Error(`no regions found in Template:${template}`);

  const regions = new Map(); // region name → { hub, address }
  for (const [, hub, name, coordinates, glyphs] of regionRows) {
    const address = fromGlyphs(glyphs).region;
    const fromCoords = fromCoordinates(coordinates.trim().replace(/xxxx$/i, '0000'))?.region;
    if (fromCoords && fromCoords !== address)
      log(`note: HUB${hub} ${name}: coordinates ${coordinates.trim()} disagree with glyphs ${glyphs}; using the glyphs`);
    regions.set(name.trim(), { hub: Number(hub), address });
  }
  const addresses = new Set([...regions.values()].map((r) => r.address));

  // --- systems, planets and moons documented in those regions ---
  const quote = (s) => `'${s.replace(/'/g, "''")}'`;
  const inRegions = `Region IN (${[...regions.keys()].map(quote).join(',')})`;
  const fields = '_pageName=page,Name,Galaxy,Region,Coordinates,Glyphs';
  const [systemRows, planetRows, moonRows] = await Promise.all([
    cargo('Systems', fields, inRegions),
    cargo('Planets', fields, inRegions),
    cargo('Moons', fields, inRegions),
  ]);

  const skipped = [];
  const points = new Map(); // key → point
  function add(kind, row) {
    const name = unescape(row.Name || row.page);
    if (/^(User|Draft)( talk)?:/i.test(row.page)) return skipped.push(`${kind} ${row.page}: user/draft page`);
    if (row.Galaxy && row.Galaxy.trim().toLowerCase() !== galaxyName.toLowerCase())
      return skipped.push(`${kind} ${row.page}: galaxy ${row.Galaxy}`);
    const address = fromGlyphs(row.Glyphs) ?? (kind === 'system' ? fromCoordinates(row.Coordinates) : undefined);
    if (!address) return skipped.push(`${kind} ${row.page}: no readable glyphs${kind === 'system' ? ' or coordinates' : ''}`);
    // Do the page's coordinates name the same system as its glyphs? (undefined: no readable coordinates)
    const fromCoords = fromCoordinates(row.Coordinates);
    const agrees = fromCoords && fromCoords.system === address.system;
    if (!addresses.has(address.region))
      return skipped.push(`${kind} ${row.page}: address ${address.region} is not a hub region (page says ${row.Region})`);
    const type = kind === 'system' ? 'system' : 'planet';
    if (type === 'planet' && address.planet === 0) return skipped.push(`${kind} ${row.page}: planet glyph 0`);
    const key = `${type}:${address.region}:${address.system}${type === 'planet' ? `:${address.planet}` : ''}`;
    const existing = points.get(key);
    // Two pages at one place, one whose coordinates agree with the glyphs and one whose
    // don't: the other page's glyphs were most likely copied, so keep only the agreeing one.
    const conflict = (page, glyphs, coordinates) =>
      `${kind} ${page}: glyphs ${glyphs} are those of another page, coordinates ${coordinates} are not`;
    if (existing && existing.first.agrees === true && agrees === false)
      return skipped.push(conflict(row.page, row.Glyphs, row.Coordinates));
    if (existing && existing.first.agrees === false && agrees === true && existing.pages.length === 1) {
      skipped.push(conflict(existing.pages[0], existing.first.glyphs, existing.first.coordinates));
      points.delete(key);
    } else if (existing) {
      if (!existing.caption.split(' / ').includes(name)) existing.caption += ` / ${name}`;
      existing.pages.push(row.page);
      return;
    }
    points.set(key, {
      galaxy, region: address.region, system: address.system,
      ...(type === 'planet' ? { planet: address.planet } : {}),
      type, caption: name, url: pageURL(row.page), pages: [row.page],
      first: { agrees, glyphs: row.Glyphs, coordinates: row.Coordinates },
    });
  }
  for (const row of systemRows) add('system', row);
  for (const row of planetRows) add('planet', row);
  for (const row of moonRows) add('moon', row);

  const hubOf = new Map([...regions.values()].map((r) => [r.address, r.hub]));
  const byAddress = (a, b) => hubOf.get(a.region) - hubOf.get(b.region) || a.system.localeCompare(b.system)
    || (a.type === b.type ? (a.planet ?? 0) - (b.planet ?? 0) : a.type === 'system' ? -1 : 1);
  const regionPoints = [...regions].sort((a, b) => a[1].hub - b[1].hub).map(([name, r]) => ({
    galaxy, region: r.address, type: 'region', caption: `HUB${r.hub} ${name}`, url: pageURL(name),
  }));
  const shared = [...points.values()].filter((p) => p.pages.length > 1);
  const pois = [...regionPoints, ...[...points.values()].sort(byAddress).map(({ pages, first, ...p }) => p)];

  writeFileSync(out, `{\n  "$schema": "https://nmsgalaxymap.com/schema/poi-collection.schema.json",\n  "title": "NMS Galactic Hub ${galaxyName}",\n`
    + `  "description": "The ${galaxyName} regions of the Galactic Hub, with the systems, planets and moons documented on its wiki",\n`
    + `  "url": ${JSON.stringify(`${WIKI}/wiki/${mainPage}#Regions_Occupied`)},\n  "points": [\n`
    + pois.map((p) => '  ' + JSON.stringify(p)).join(',\n') + '\n]\n}\n');

  const count = (type) => pois.filter((p) => p.type === type).length;
  log(`${regions.size} regions; ${systemRows.length} system, ${planetRows.length} planet and ${moonRows.length} moon pages: `
    + `wrote ${count('region')} region, ${count('system')} system and ${count('planet')} planet POIs to ${out}`);
  if (shared.length) log(`merged ${shared.length} places with several pages (the first page is the url):\n  `
    + shared.map((p) => `${p.type} ${p.region}:${p.system}${p.planet ? `:${p.planet}` : ''}: ${p.pages.join(', ')}`).join('\n  '));
  if (skipped.length) log(`skipped ${skipped.length}:\n  ${skipped.join('\n  ')}`);
}

const ids = process.argv.slice(2).map((a) => a.toLowerCase());
for (const id of ids) if (!HUBS[id]) throw new Error(`unknown hub ${id}; use ${Object.keys(HUBS).join(', ')}`);
for (const id of ids.length ? ids : Object.keys(HUBS)) await makeHub(id, HUBS[id]);
