// The logo is drawn once (public/logo.svg); the pages' headers hold copies
// of its three paths, and the PNG icons are pictures of the SVGs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url));
const text = (path) => read(path).toString('utf8');
/** The paths of a drawing, as [color, shape]. */
const paths = (svg) => [...svg.matchAll(/<path fill="([^"]+)" d="([^"]+)"\/>/g)].map((m) => [m[1], m[2]]);
const viewBox = (svg) => /<svg [^>]*viewBox="([^"]+)"/.exec(svg)[1];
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

test("the pages' headers hold the logo: its tile, its penguin and its ladder", () => {
  const drawing = text('public/logo.svg');
  const logo = paths(drawing);
  assert.equal(logo.length, 3);
  for (const page of PAGES) {
    const [header] = /<header[\s\S]*?<\/header>/.exec(text(page));
    assert.deepEqual(paths(header), logo, page);
    assert.equal(header.match(/<path/g).length, 3, page);
    assert.equal(viewBox(header), viewBox(drawing), page);
  }
});

test('every icon a page names is there', () => {
  for (const page of PAGES) {
    const icons = [...text(page).matchAll(/<link rel="(?:apple-touch-)?icon" href="\/?([^"]+)"/g)].map((m) => m[1]);
    assert.ok(icons.includes('icon.svg') && icons.includes('icon.png'), page);
    for (const icon of icons) assert.ok(existsSync(new URL(`../public/${icon}`, import.meta.url)), `${page}: ${icon}`);
  }
});

test('the icons have the sizes browsers expect, and hold the picture only', () => {
  for (const [name, drawing, size] of [['icon.png', 'icon.svg', 32], ['apple-touch-icon.png', 'logo.svg', 180]]) {
    const found = chunks(read(`public/${name}`));
    assert.deepEqual(found.map(([type]) => type), ['IHDR', 'PLTE', 'IDAT', 'IEND'], name);
    const [[, head], [, colors], [, data]] = found;
    assert.deepEqual([head.readUInt32BE(0), head.readUInt32BE(4)], [size, size], name);
    // The first pixel is the tile: a picture of an older logo has another color there.
    const first = inflateSync(data)[1] >> (8 - head[8]);
    const [[tile]] = paths(text(`public/${drawing}`));
    assert.equal(`#${colors.subarray(first * 3, first * 3 + 3).toString('hex')}`, tile, name);
  }
  for (const name of ['icon.svg', 'logo.svg']) {
    assert.match(text(`public/${name}`), /^<svg xmlns="[^"]+" viewBox="0 0 (\d+) \1"><path fill="[^"]+" d="M0 0H\1V\1H0z"\/>(<path fill="[^"]+" d="[^"]+"\/>)+<\/svg>\s*$/, name);
  }
});
