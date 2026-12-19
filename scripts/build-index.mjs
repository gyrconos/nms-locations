#!/usr/bin/env node
// Builds the GitHub Pages site for nms-locations.
//
// Copies everything under locations/ to the root of _site/ (so URLs have no
// /locations/ segment), validates every .json file against the POI collection
// schema, and writes _site/index.json describing each collection.
//
// Usage: node scripts/build-index.mjs [--check]
//   --check   validate only, write nothing
// Env:   SITE_URL  public base URL of the site (default: the gyrconos Pages URL)

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'locations');
const OUT = join(ROOT, '_site');
const SCHEMA = join(ROOT, 'schema', 'poi-collection.schema.json');
const INDEX_SCHEMA_VERSION = 1;
// Names the build writes at the site root, so locations/ must not contain them.
const RESERVED = new Set(['index.json', 'index.html']);

const checkOnly = process.argv.includes('--check');
const siteUrl = withSlash(process.env.SITE_URL || 'https://gyrconos.github.io/nms-locations/');

function withSlash(url) {
  return url.endsWith('/') ? url : `${url}/`;
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

function git(...args) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}

const ajv = new Ajv2020({ allErrors: true });
const validate = ajv.compile(JSON.parse(readFileSync(SCHEMA, 'utf8')));

const errors = [];
const sets = [];

for (const name of readdirSync(SRC)) {
  if (RESERVED.has(name)) errors.push(`locations/${name}: name is reserved for the generated site`);
}

for (const file of walk(SRC)) {
  const path = relative(SRC, file).split(sep).join('/');
  if (!path.endsWith('.json')) continue;
  const label = `locations/${path}`;

  const bytes = readFileSync(file);
  let data;
  try {
    data = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    errors.push(`${label}: invalid JSON: ${e.message}`);
    continue;
  }
  if (!validate(data)) {
    for (const err of validate.errors) errors.push(`${label}: ${err.instancePath || '/'} ${err.message}`);
    continue;
  }

  // The schema also accepts a bare array of points; index both forms.
  const meta = Array.isArray(data) ? {} : data;
  const points = Array.isArray(data) ? data : data.points;
  const types = {};
  const galaxies = new Set();
  for (const p of points) {
    types[p.type] = (types[p.type] || 0) + 1;
    galaxies.add(p.galaxy);
  }

  const slash = path.indexOf('/');
  sets.push({
    id: path.replace(/\.json$/, ''),
    path,
    url: siteUrl + path,
    category: slash === -1 ? null : path.slice(0, slash),
    title: meta.title ?? null,
    description: meta.description ?? null,
    ...(meta.url ? { homepage: meta.url } : {}),
    pointCount: points.length,
    types,
    galaxies: [...galaxies].sort((a, b) => a - b),
    updated: git('log', '-1', '--format=%cI', '--', `locations/${path}`),
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
}

if (errors.length) {
  console.error(`${errors.length} problem(s):\n  ${errors.join('\n  ')}`);
  process.exit(1);
}

const index = {
  schemaVersion: INDEX_SCHEMA_VERSION,
  generated: new Date().toISOString(),
  commit: process.env.GITHUB_SHA || git('rev-parse', 'HEAD'),
  baseUrl: siteUrl,
  pointSchema: 'https://nmsgalaxymap.com/schema/poi-collection.schema.json',
  sets,
};

if (checkOnly) {
  console.log(`OK: ${sets.length} collections valid`);
} else {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  cpSync(SRC, OUT, { recursive: true });
  writeFileSync(join(OUT, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
  console.log(`Built _site/ with ${sets.length} collections, base URL ${siteUrl}`);
}
