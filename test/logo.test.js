// The logo is drawn once (public/logo.svg); the pages' headers hold copies
// of its two paths, and the PNG icons are pictures of the SVGs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url));
const text = (path) => read(path).toString('utf8');
const paths = (svg) => [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
const PAGES = ['index.html', 'public/404.html'];

/** The chunks of a PNG, as [type, data]. */
function chunks(png) {
  assert.equal(png.toString('latin1', 1, 4), 'PNG');
  const out = [];
  for (let i = 8; i < png.length;) {
    const size = png.readUInt32BE(i);
    out.push([png.toString('latin1', i + 4, i + 8), png.subarray(i + 8, i + 8 + size)]);
    i += 12 + size;
  }
  return out;
}

test("the pages' headers hold the logo's ladder and boots", () => {
  const [, ladder, boots] = paths(text('public/logo.svg')); // the first is the tile
  for (const page of PAGES) {
    const header = /<header[\s\S]*?<\/header>/.exec(text(page))[0];
    assert.deepEqual(paths(header), [ladder, boots], page);
  }
});

test('every icon a page names is there', () => {
  for (const page of PAGES) {
    const icons = [...text(page).matchAll(/<link rel="(?:apple-touch-)?icon" href="\/?([^"]+)"/g)].map((m) => m[1]);
    assert.ok(icons.includes('favicon.svg') && icons.includes('favicon.png'), page);
    for (const icon of icons) assert.ok(existsSync(new URL(`../public/${icon}`, import.meta.url)), `${page}: ${icon}`);
  }
});

test('the icons have the sizes browsers expect, and hold the picture only', () => {
  for (const [name, size] of [['favicon.png', 32], ['apple-touch-icon.png', 180]]) {
    const found = chunks(read(`public/${name}`));
    assert.deepEqual(found.map(([type]) => type), ['IHDR', 'PLTE', 'IDAT', 'IEND'], name);
    assert.deepEqual([found[0][1].readUInt32BE(0), found[0][1].readUInt32BE(4)], [size, size], name);
  }
  for (const name of ['favicon.svg', 'logo.svg']) {
    assert.deepEqual([...new Set([...text(`public/${name}`).matchAll(/<(\w+)/g)].map((m) => m[1]))], ['svg', 'path'], name);
  }
});
