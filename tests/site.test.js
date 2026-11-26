// Checks on the deployed files themselves: things that would only show up as
// a broken offline copy or a blocked script on the live site.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(root, 'public');
const read = (path) => readFileSync(join(root, path), 'utf8');

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(path);
    return entry.name === '.DS_Store' ? [] : [relative(pub, path).split('\\').join('/')];
  });
}

function offlineAssets() {
  const list = /const ASSETS = \[([^\]]*)\]/.exec(read('public/sw.js'));
  assert.ok(list, 'sw.js should define ASSETS');
  return [...list[1].matchAll(/'([^']*)'/g)].map((m) => m[1]);
}

test('the offline copy lists every deployed file', () => {
  const assets = offlineAssets();
  assert.ok(assets.includes('./'), 'the page address itself must be cached');
  const listed = assets.filter((a) => a !== './').sort();
  // The service worker is fetched by the browser itself and is not in its own cache.
  const deployed = filesUnder(pub).filter((f) => f !== 'sw.js').sort();
  assert.deepEqual(listed, deployed);
});

test('the page only loads files that exist and are cached for offline use', () => {
  const html = read('public/index.html');
  const assets = offlineAssets();
  const refs = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(refs.length >= 5);
  for (const ref of refs) {
    assert.ok(!/^[a-z]+:|^\/\//i.test(ref), `${ref} should be a file on this site`);
    assert.ok(existsSync(join(pub, ref)), `${ref} is missing`);
    assert.ok(assets.includes(ref), `${ref} is not in the offline list`);
  }
});

// The server sends "Content-Security-Policy: default-src 'self'", which
// blocks all of these, so they would silently do nothing on the live site.
test('the page has no inline scripts, styles or handlers', () => {
  const html = read('public/index.html');
  for (const tag of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    assert.match(tag[1], /\bsrc=/, 'scripts must be loaded from files');
    assert.equal(tag[2].trim(), '');
  }
  assert.doesNotMatch(html, /<style\b/);
  assert.doesNotMatch(html, /\sstyle=/);
  assert.doesNotMatch(html, /\son[a-z]+=/);
  assert.doesNotMatch(html, /javascript:/i);
});

test('the scripts avoid what the content security policy blocks', () => {
  for (const file of ['public/app.js', 'public/keycard.js', 'public/sw.js', 'public/vendor/qrcode.js']) {
    const code = read(file);
    assert.doesNotMatch(code, /\beval\s*\(/, file);
    assert.doesNotMatch(code, /new Function\s*\(/, file);
  }
  const csp = /Content-Security-Policy "([^"]+)"/.exec(read('deploy/Caddyfile'));
  assert.ok(csp, 'Caddyfile should set a content security policy');
  assert.match(csp[1], /default-src 'self'/);
  assert.doesNotMatch(csp[1], /unsafe-inline|unsafe-eval/);
});

test('every element the interface looks up exists in the page', () => {
  const html = read('public/index.html');
  const ids = [...read('public/app.js').matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(ids.length > 10);
  for (const id of new Set(ids)) {
    assert.ok(html.includes(`id="${id}"`), `index.html has no element with id "${id}"`);
  }
});

test('the manifest is valid and its icons are real PNGs of the stated size', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'));
  assert.ok(manifest.name && manifest.short_name && manifest.start_url);
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.some((icon) => icon.sizes === '192x192'));
  assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512'));
  const icons = manifest.icons.map((icon) => [icon.src, icon.sizes]);
  icons.push(['icons/apple-touch-icon.png', '180x180']);
  for (const [src, sizes] of icons) {
    const png = readFileSync(join(pub, src));
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG', src);
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, sizes, src);
  }
});

test('the page theme matches the manifest', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'));
  const theme = /<meta name="theme-color" content="([^"]+)">/.exec(read('public/index.html'));
  assert.equal(theme[1], manifest.theme_color);
  assert.match(read('public/styles.css'), new RegExp(`--bg: ${manifest.background_color};`));
});
