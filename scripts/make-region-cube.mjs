#!/usr/bin/env node
/**
 * Writes a POI collection of size × size × size adjacent Euclid regions
 * forming a cube, e.g. to look at how the region nebulae and markers line up.
 *
 *   node scripts/make-region-cube.mjs <size> <x> <y> <z> [out.json]
 *
 * Without out.json it writes to stdout. Prefer giving a file: in Windows
 * PowerShell, `>` can add a byte order mark or re-encode the output.
 *
 * x, y, z are signed region coordinates (X/Z −2048..2047, Y −128..127) of the
 * cube's centre; an even size has no middle region, so its offsets run from
 * −size/2 to size/2 − 1 (10 → −5..+4). Each point is a region with the caption
 * "Cube (dx, dy, dz)" (its offset from the centre) and a colour by position:
 * red follows X, green Y, blue Z, from #404040 to #FFFFFF (not black, so the
 * markers stay visible). One point per line, like most files in locations/.
 *
 * The cubes in locations/test were made with
 *   node scripts/make-region-cube.mjs 5 600 10 -450 locations/test/region-cube-5x5x5.json
 *   node scripts/make-region-cube.mjs 10 -900 -20 700 locations/test/region-cube-10x10x10.json
 *   node scripts/make-region-cube.mjs 16 1024 96 1024 locations/test/region-cube-16x16x16.json
 * (the 5 × 5 × 5 file's description says "centred on" instead of "around").
 */
import { writeFileSync } from 'node:fs';

const [outFile] = process.argv.slice(6);
const args = process.argv.slice(2, 6).map(Number);
if (process.argv.length > 7 || args.length !== 4 || !args.every(Number.isInteger) || args[0] < 2) {
  console.error('usage: node scripts/make-region-cube.mjs <size ≥ 2> <x> <y> <z> [out.json]');
  process.exit(1);
}
const [n, cx, cy, cz] = args;
const lo = -Math.floor(n / 2), hi = lo + n - 1;
for (const [axis, c, min, max] of [['X', cx, -2048, 2047], ['Y', cy, -128, 127], ['Z', cz, -2048, 2047]]) {
  if (c + lo < min || c + hi > max) {
    console.error(`${axis} ${c + lo}..${c + hi} is outside the galaxy (${min}..${max})`);
    process.exit(1);
  }
}

/** Two's complement hex of a signed coordinate, bits / 4 digits. */
const hex = (v, bits) => ((v + (1 << bits)) % (1 << bits)).toString(16).toUpperCase().padStart(bits / 4, '0');
/** Colour channel for an offset: 0x40 at lo up to 0xFF at hi. */
const channel = d => Math.round(64 + (d - lo) / (n - 1) * 191).toString(16).padStart(2, '0').toUpperCase();
const signed = d => (d >= 0 ? '+' : '') + d;

const points = [];
for (let dy = lo; dy <= hi; dy++)
  for (let dz = lo; dz <= hi; dz++)
    for (let dx = lo; dx <= hi; dx++)
      points.push({
        type: 'region', galaxy: 0,
        region: hex(cy + dy, 8) + hex(cz + dz, 12) + hex(cx + dx, 12),   // YYZZZXXX
        color: '#' + channel(dx) + channel(dy) + channel(dz),
        caption: `Cube (${signed(dx)}, ${signed(dy)}, ${signed(dz)})`,
      });

const head = {
  $schema: 'https://nmsgalaxymap.com/schema/poi-collection.schema.json',
  title: `Region Cube ${n}×${n}×${n}`,
  description: `${n ** 3} adjacent Euclid regions in a ${n} × ${n} × ${n} cube around X ${cx}, Y ${cy}, Z ${cz}, coloured by position (red = X, green = Y, blue = Z)`,
};
const json = '{\n'
  + Object.entries(head).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`).join('\n')
  + '\n  "points": [\n' + points.map(p => '    ' + JSON.stringify(p)).join(',\n') + '\n  ]\n}\n';
if (outFile) {
  writeFileSync(outFile, json);
  console.error(`wrote ${points.length} regions to ${outFile}`);
} else {
  process.stdout.write(json);
}
