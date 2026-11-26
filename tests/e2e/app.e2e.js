// Browser tests for the interface: the real page in headless Chrome, served
// from public/. Run with `npm run test:e2e`.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { STANDARD, decode, defaultsFor, encode, generate } from '../../public/keycard.js';
import { launchBrowser, startServer } from './browser.js';

let browser;
let server;

before(async () => {
  [browser, server] = await Promise.all([launchBrowser(), startServer()]);
});

after(async () => {
  await browser?.close();
  await server?.close();
});

// Runs `fn` with a fresh tab (empty storage) and fails on any page error.
async function withPage(options, fn) {
  if (typeof options === 'function') [options, fn] = [{}, options];
  const page = await browser.newPage(options);
  try {
    await fn(page);
    assert.deepEqual(page.errors, [], 'the page logged errors');
  } finally {
    await page.close();
  }
}

const home = () => `${server.origin}/`;
const joinLink = (code) => `${server.origin}/#j=${code}`;

const cells = (page) =>
  page.eval(`[...document.querySelectorAll('#grid .cell')].map((cell) => cell.classList[1])`);
const stored = (page, key) => page.eval(`JSON.parse(localStorage.getItem(${JSON.stringify(key)}))`);
const partnerView = (card) => card.partner.slice().reverse();

const LABELS = {
  rows: 'Rows',
  cols: 'Columns',
  agents: 'Agents',
  assassins: 'Assassins',
  shared: 'Shared agents',
  assassinAgents: 'Assassin hiding an agent',
  assassinBoth: 'Double assassins',
};
const plus = (key) => `[aria-label="Increase ${LABELS[key]}"]`;
const minus = (key) => `[aria-label="Decrease ${LABELS[key]}"]`;

// The numbers showing on the setup screen, as a settings object.
async function shownSettings(page) {
  const out = {};
  for (const key of Object.keys(LABELS)) {
    out[key] = Number(await page.eval(`document.querySelector('${plus(key)}').previousElementSibling.textContent`));
  }
  return out;
}

// Generates a card as the host and returns { code, card }.
async function hostCard(page) {
  await page.open(home());
  await page.click('#generate');
  const game = await stored(page, 'cda.game');
  const { settings, seed } = decode(game.code);
  return { code: game.code, card: generate(settings, seed) };
}

test('a first visit shows the setup screen with the standard game', async () => {
  await withPage(async (page) => {
    await page.open(home());
    assert.equal(await page.visible('#setup'), true);
    assert.equal(await page.visible('#card'), false);
    assert.equal(await page.visible('#notice'), false);
    assert.equal(await page.visible('#back'), false);
    assert.deepEqual(await shownSettings(page), { ...STANDARD });
    assert.equal(await page.eval(`document.getElementById('summary').innerText`), '15 agents to find\n5 × 5 grid · 13 bystanders per side');
    assert.equal(await page.eval(`document.getElementById('reset').disabled`), true);
    assert.equal(await page.eval(`document.title`), 'Duet Key Cards');
  });
});

test('steppers change the settings and stop at their limits', async () => {
  await withPage(async (page) => {
    await page.open(home());

    await page.click(plus('agents'));
    assert.deepEqual(await shownSettings(page), { ...STANDARD, agents: 10 });
    assert.match(await page.text('#summary'), /17 agents to find/);
    assert.match(await page.text('#summary'), /12 bystanders per side/);
    assert.equal(await page.eval(`document.getElementById('reset').disabled`), false);

    // A new grid size loads the recommended counts for that size.
    await page.click(plus('rows'));
    assert.deepEqual(await shownSettings(page), defaultsFor(6, 5));
    assert.equal(await page.eval(`document.getElementById('reset').disabled`), true);

    // Rows stop at 3 and at 8.
    for (let i = 0; i < 3; i++) await page.click(minus('rows'));
    assert.deepEqual(await shownSettings(page), defaultsFor(3, 5));
    assert.equal(await page.eval(`document.querySelector('${minus('rows')}').disabled`), true);
    for (let i = 0; i < 5; i++) await page.click(plus('rows'));
    assert.equal(await page.eval(`document.querySelector('${plus('rows')}').disabled`), true);
    assert.deepEqual(await shownSettings(page), defaultsFor(8, 5));

    // Counts stop at zero.
    await page.click(minus('assassinBoth'));
    await page.click(minus('assassinBoth'));
    assert.equal((await shownSettings(page)).assassinBoth, 0);
    assert.equal(await page.eval(`document.querySelector('${minus('assassinBoth')}').disabled`), true);

    // Reset returns to the recommended counts for the current size.
    await page.click('#reset');
    assert.deepEqual(await shownSettings(page), defaultsFor(8, 5));
  });
});

test('an overlap cannot be raised past what it overlaps', async () => {
  await withPage(async (page) => {
    await page.open(home());
    // Standard: 3 assassins, 1 hiding an agent, 1 double. One more double fits, then no more.
    await page.click(plus('assassinBoth'));
    assert.equal((await shownSettings(page)).assassinBoth, 2);
    assert.equal(await page.eval(`document.querySelector('${plus('assassinBoth')}').disabled`), true);
    await page.click(plus('assassinBoth'));
    assert.equal((await shownSettings(page)).assassinBoth, 2);
  });
});

test('settings are remembered for the next visit', async () => {
  await withPage(async (page) => {
    await page.open(home());
    await page.click(plus('cols'));
    await page.click(minus('agents'));
    const chosen = await shownSettings(page);
    assert.deepEqual(chosen, { ...defaultsFor(5, 6), agents: defaultsFor(5, 6).agents - 1 });
    await page.reload();
    assert.deepEqual(await shownSettings(page), chosen);
  });
});

test('generating shows the host side of a card built from the settings', async () => {
  await withPage(async (page) => {
    await page.open(home());
    await page.click(plus('rows'));
    await page.click('#generate');

    assert.equal(await page.visible('#card'), true);
    assert.equal(await page.visible('#setup'), false);
    const game = await stored(page, 'cda.game');
    assert.equal(game.role, 'host');
    const { settings, seed } = decode(game.code);
    assert.deepEqual(settings, defaultsFor(6, 5));
    assert.deepEqual(await cells(page), generate(settings, seed).host);

    assert.equal(await page.text('#card-title'), 'Your key card');
    assert.equal(await page.text('#card-meta'), '6 × 5 · 18 agents to find between you');
    assert.equal(await page.visible('#show-qr'), true);
    assert.equal(await page.text('#new'), 'New card');
    // The grid is laid out with the chosen number of columns.
    assert.equal(await page.eval(`getComputedStyle(document.getElementById('grid')).gridTemplateColumns.split(' ').length`), 5);
  });
});

test('each kind of square looks different and the card is described for screen readers', async () => {
  await withPage(async (page) => {
    const { card } = await hostCard(page);
    const look = (type) =>
      page.eval(`getComputedStyle(document.querySelector('#grid .${type}')).backgroundColor`);
    assert.equal(await look('agent'), 'rgb(47, 158, 79)');
    assert.equal(await look('assassin'), 'rgb(10, 10, 10)');
    assert.equal(await look('bystander'), 'rgb(217, 199, 163)');
    // The legend uses the same colours.
    assert.equal(await page.eval(`getComputedStyle(document.querySelector('.swatch.agent')).backgroundColor`), 'rgb(47, 158, 79)');

    const label = await page.eval(`document.getElementById('grid').getAttribute('aria-label')`);
    assert.ok(label.startsWith(`Key card. Row 1: ${card.host.slice(0, 5).join(', ')}. Row 2: `));
    assert.ok(label.endsWith(`Row 5: ${card.host.slice(20).join(', ')}.`));
  });
});

test('the card fits a phone screen without scrolling, at every grid shape', async () => {
  await withPage(async (page) => {
    for (const [rows, cols] of [[5, 5], [3, 8], [8, 8], [8, 3]]) {
      await page.open(joinLink(encode(defaultsFor(rows, cols), 7)));
      const fit = await page.eval(`({
        page: document.documentElement.scrollHeight,
        screen: innerHeight,
        sideways: document.documentElement.scrollWidth > innerWidth,
        cell: document.querySelector('.cell').getBoundingClientRect().width,
      })`);
      assert.ok(fit.page <= fit.screen, `${rows}x${cols} needs scrolling: ${fit.page} > ${fit.screen}`);
      assert.equal(fit.sideways, false, `${rows}x${cols} scrolls sideways`);
      assert.ok(fit.cell >= 24, `${rows}x${cols} squares are only ${fit.cell}px`);
    }
  });
});

test('the card and the settings survive a reload', async () => {
  await withPage(async (page) => {
    const { card } = await hostCard(page);
    await page.reload();
    assert.equal(await page.visible('#card'), true);
    assert.deepEqual(await cells(page), card.host);
    assert.equal(await page.visible('#show-qr'), true);
  });
});

test('new card goes to setup, and back returns to the same card', async () => {
  await withPage(async (page) => {
    const { code, card } = await hostCard(page);
    await page.click('#new');
    assert.equal(await page.visible('#setup'), true);
    assert.equal(await page.visible('#back'), true);
    await page.click('#back');
    assert.equal(await page.visible('#card'), true);
    assert.deepEqual(await cells(page), card.host);

    // Generating again replaces the card with a different one.
    await page.click('#new');
    await page.click('#generate');
    const next = await stored(page, 'cda.game');
    assert.notEqual(next.code, code);
    assert.equal(await page.visible('#card'), true);
  });
});

test('the QR code holds the join link for this card', async () => {
  await withPage(async (page) => {
    const { code } = await hostCard(page);
    assert.equal(await page.eval(`document.getElementById('qr-dialog').open`), false);
    await page.click('#show-qr');
    assert.equal(await page.eval(`document.getElementById('qr-dialog').open`), true);
    assert.equal(await page.visible('#qr svg'), true);

    // Build the expected code from the link and compare the dark squares.
    const expected = await page.eval(`(() => {
      const qr = qrcode(0, 'M');
      qr.addData(${JSON.stringify(joinLink(code))});
      qr.make();
      const n = qr.getModuleCount();
      let path = '';
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) path += 'M' + (c + 4) + ' ' + (r + 4) + 'h1v1h-1z';
      return { path, size: n + 8 };
    })()`);
    assert.equal(await page.eval(`document.querySelector('#qr svg path').getAttribute('d')`), expected.path);
    assert.equal(await page.eval(`document.querySelector('#qr svg').getAttribute('viewBox')`), `0 0 ${expected.size} ${expected.size}`);
    // Dark on white with a quiet border, whatever the page theme.
    assert.equal(await page.eval(`document.querySelector('#qr svg rect').getAttribute('fill')`), '#fff');
    assert.equal(await page.eval(`getComputedStyle(document.getElementById('qr')).backgroundColor`), 'rgb(255, 255, 255)');

    await page.click('#close-qr');
    assert.equal(await page.eval(`document.getElementById('qr-dialog').open`), false);
  });
});

test('share uses the phone share sheet when there is one', async () => {
  const init = `
    window.__shared = [];
    Object.defineProperty(navigator, 'share', { configurable: true, value: async (data) => { window.__shared.push(data); } });
  `;
  await withPage({ init }, async (page) => {
    const { code } = await hostCard(page);
    await page.click('#show-qr');
    await page.click('#share');
    await page.waitFor(`window.__shared.length === 1`);
    assert.deepEqual(await page.eval(`window.__shared[0]`), { url: joinLink(code) });
    assert.equal(await page.text('#share'), 'Share link instead');
  });
});

test('closing the share sheet does nothing', async () => {
  const init = `
    window.__prompts = 0;
    window.prompt = () => { window.__prompts++; return null; };
    Object.defineProperty(navigator, 'share', { configurable: true, value: async () => {
      window.__shareTried = true;
      throw new DOMException('cancelled', 'AbortError');
    } });
  `;
  await withPage({ init }, async (page) => {
    await hostCard(page);
    await page.click('#show-qr');
    await page.click('#share');
    await page.waitFor(`window.__shareTried`);
    await page.eval(`new Promise((done) => setTimeout(done, 50))`);
    assert.equal(await page.eval(`window.__prompts`), 0);
    assert.equal(await page.text('#share'), 'Share link instead');
  });
});

test('share copies the link when there is no share sheet', async () => {
  const init = `
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copied = text; } } });
  `;
  await withPage({ init }, async (page) => {
    const { code } = await hostCard(page);
    await page.click('#show-qr');
    await page.click('#share');
    await page.waitFor(`document.getElementById('share').textContent === 'Link copied'`);
    assert.equal(await page.eval(`window.__copied`), joinLink(code));
    // The button label goes back after a moment.
    await page.waitFor(`document.getElementById('share').textContent === 'Share link instead'`);
  });
});

test('share falls back to showing the link when copying fails', async () => {
  const init = `
    window.prompt = (message, value) => { window.__prompt = { message, value }; return null; };
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied'); } } });
  `;
  await withPage({ init }, async (page) => {
    const { code } = await hostCard(page);
    await page.click('#show-qr');
    await page.click('#share');
    await page.waitFor(`window.__prompt`);
    assert.deepEqual(await page.eval(`window.__prompt`), {
      message: 'Copy this link and send it to your partner:',
      value: joinLink(code),
    });
  });
});

test("a join link opens the partner's side, turned to face the other seat", async () => {
  await withPage(async (host) => {
    const { code, card } = await hostCard(host);
    await withPage(async (partner) => {
      await partner.open(joinLink(code));
      assert.equal(await partner.visible('#card'), true);
      assert.deepEqual(await cells(partner), partnerView(card));
      assert.notDeepEqual(await cells(partner), await cells(host));
      assert.equal(await partner.text('#card-title'), "Your key card (partner's side)");
      assert.equal(await partner.text('#card-meta'), await host.text('#card-meta'));
      // The partner cannot hand the card on, and starts their own game instead.
      assert.equal(await partner.visible('#show-qr'), false);
      assert.equal(await partner.text('#new'), 'Start a new game');
      // The code leaves the address bar, and a reload still shows the partner's side.
      assert.equal(await partner.eval(`location.href`), home());
      assert.deepEqual(await stored(partner, 'cda.game'), { code, role: 'join' });
      await partner.reload();
      assert.deepEqual(await cells(partner), partnerView(card));
      assert.equal(await partner.visible('#show-qr'), false);
    });
  });
});

test('the two phones agree on every square', async () => {
  await withPage(async (host) => {
    await host.open(home());
    await host.click(plus('cols'));
    await host.click(minus('rows'));
    await host.click('#generate');
    const { code } = await stored(host, 'cda.game');
    const { settings } = decode(code);
    await withPage(async (partner) => {
      await partner.open(joinLink(code));
      const mine = await cells(host);
      const theirs = (await cells(partner)).reverse(); // turn the partner's phone around
      const both = (a, b) => mine.filter((type, i) => type === a && theirs[i] === b).length;
      assert.equal(mine.length, settings.rows * settings.cols);
      assert.equal(both('agent', 'agent'), settings.shared);
      assert.equal(both('assassin', 'assassin'), settings.assassinBoth);
      assert.equal(both('agent', 'assassin'), settings.assassinAgents);
      assert.equal(both('assassin', 'agent'), settings.assassinAgents);
      assert.equal(mine.filter((type) => type === 'agent').length, settings.agents);
      assert.equal(theirs.filter((type) => type === 'agent').length, settings.agents);
    });
  });
});

test('scanning another code while the page is open switches to that card', async () => {
  await withPage(async (page) => {
    const first = encode(STANDARD, 111);
    const second = encode(defaultsFor(4, 6), 222);
    await page.open(joinLink(first));
    assert.deepEqual(await cells(page), partnerView(generate(STANDARD, 111)));
    await page.eval(`location.hash = 'j=${second}'`);
    await page.waitFor(`document.querySelectorAll('#grid .cell').length === 24`);
    assert.deepEqual(await cells(page), partnerView(generate(defaultsFor(4, 6), 222)));
    assert.equal(await page.eval(`location.hash`), '');
    assert.equal((await stored(page, 'cda.game')).code, second);
  });
});

test('a join link replaces a card this phone was hosting', async () => {
  await withPage(async (page) => {
    await hostCard(page);
    const code = encode(STANDARD, 333);
    await page.open(joinLink(code));
    assert.deepEqual(await cells(page), partnerView(generate(STANDARD, 333)));
    assert.equal(await page.visible('#show-qr'), false);
    assert.deepEqual(await stored(page, 'cda.game'), { code, role: 'join' });
  });
});

test('a broken join link explains itself and keeps the current card', async () => {
  const bad = ['%E0%A4%A', 'hello', '2.5.5.9.3.3.1.1.a', '1.5.5.9.3.9.1.1.a', '<img src=x onerror=alert(1)>'];
  await withPage(async (page) => {
    // With no card yet.
    await page.open(joinLink(bad[0]));
    assert.equal(await page.visible('#setup'), true);
    assert.equal(await page.text('#notice'), "That link isn't a valid key card. Ask your partner to show the QR code again.");
    assert.equal(await page.visible('#back'), false);
    assert.equal(await stored(page, 'cda.game'), null);

    // With a card already showing.
    const { code, card } = await hostCard(page);
    for (const link of bad) {
      await page.open(joinLink(link));
      assert.equal(await page.visible('#notice'), true, link);
      assert.equal(await page.eval(`location.hash`), '', link);
      assert.equal(await page.eval(`document.querySelectorAll('img').length`), 0, link);
      assert.deepEqual(await stored(page, 'cda.game'), { code, role: 'host' }, link);
    }
    await page.click('#back');
    assert.deepEqual(await cells(page), card.host);
    assert.equal(await page.visible('#notice'), false);
  });
});

test('damaged saved data falls back to a fresh start', async () => {
  await withPage(async (page) => {
    await page.open(home());
    await page.eval(`
      localStorage.setItem('cda.settings', '{not json');
      localStorage.setItem('cda.game', JSON.stringify({ code: 'nonsense', role: 'host' }));
    `);
    await page.reload();
    assert.equal(await page.visible('#setup'), true);
    assert.deepEqual(await shownSettings(page), { ...STANDARD });

    // Saved settings that could not be built are ignored too.
    await page.eval(`
      localStorage.setItem('cda.settings', JSON.stringify({ rows: 5, cols: 5, agents: 99, assassins: 3, shared: 3, assassinAgents: 1, assassinBoth: 1 }));
      localStorage.setItem('cda.game', '"just a string"');
    `);
    await page.reload();
    assert.deepEqual(await shownSettings(page), { ...STANDARD });
    await page.click('#generate');
    assert.equal((await cells(page)).length, 25);

    // A saved card with an unknown role is shown as the host's.
    await page.eval(`localStorage.setItem('cda.game', JSON.stringify({ code: '${encode(STANDARD, 5)}', role: 'spectator' }))`);
    await page.reload();
    assert.deepEqual(await cells(page), generate(STANDARD, 5).host);
    assert.equal(await page.visible('#show-qr'), true);
  });
});

test('the app still works when the browser blocks storage', async () => {
  const init = `
    Storage.prototype.getItem = () => { throw new DOMException('blocked', 'SecurityError'); };
    Storage.prototype.setItem = () => { throw new DOMException('blocked', 'SecurityError'); };
  `;
  await withPage({ init }, async (page) => {
    await page.open(home());
    assert.deepEqual(await shownSettings(page), { ...STANDARD });
    await page.click(plus('agents'));
    assert.equal((await shownSettings(page)).agents, 10);
    await page.click('#generate');
    assert.equal(await page.visible('#card'), true);
    assert.equal((await cells(page)).filter((type) => type === 'agent').length, 10);
    await page.click('#show-qr');
    assert.equal(await page.visible('#qr svg'), true);
    await page.click('#close-qr');

    const code = encode(STANDARD, 444);
    await page.open(joinLink(code));
    assert.deepEqual(await cells(page), partnerView(generate(STANDARD, 444)));
    // Nothing was saved, so a reload starts over.
    await page.reload();
    assert.equal(await page.visible('#setup'), true);
  });
});

test('the screen is kept awake while a card is showing', async () => {
  const init = `
    window.__wake = { requests: 0, releases: 0 };
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
      request: async (kind) => {
        window.__wake.kind = kind;
        window.__wake.requests++;
        return { release: async () => { window.__wake.releases++; } };
      },
    } });
  `;
  await withPage({ init }, async (page) => {
    await page.open(home());
    assert.deepEqual(await page.eval(`window.__wake`), { requests: 0, releases: 0 });
    await page.click('#generate');
    await page.waitFor(`window.__wake.requests === 1`);
    assert.equal(await page.eval(`window.__wake.kind`), 'screen');
    await page.click('#new');
    await page.waitFor(`window.__wake.releases === 1`);
    // Coming back to the tab asks again, because browsers drop the lock when a tab is hidden.
    await page.click('#back');
    await page.waitFor(`window.__wake.requests === 2`);
    await page.eval(`document.dispatchEvent(new Event('visibilitychange'))`);
    await page.waitFor(`window.__wake.requests === 3`);
  });
});

test('a refused wake lock is not an error', async () => {
  const init = `
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
      request: async () => { window.__refused = true; throw new DOMException('low power', 'NotAllowedError'); },
    } });
  `;
  await withPage({ init }, async (page) => {
    const { card } = await hostCard(page);
    await page.waitFor(`window.__refused`);
    assert.deepEqual(await cells(page), card.host);
  });
});

test('once visited, the site works with no connection', async () => {
  // Its own server, so it can be switched off.
  const site = await startServer();
  let stopped = false;
  try {
    await withPage(async (page) => {
      await page.open(`${site.origin}/`);
      await page.click('#generate');
      const game = await stored(page, 'cda.game');
      const { settings, seed } = decode(game.code);
      const card = generate(settings, seed);

      await page.eval(`navigator.serviceWorker.ready.then(() => true)`);
      const cached = await page.eval(`caches.keys().then(async (names) => {
        const paths = [];
        for (const name of names) for (const request of await (await caches.open(name)).keys()) paths.push(new URL(request.url).pathname);
        return paths.sort();
      })`);
      assert.deepEqual(cached, [
        '/',
        '/app.js',
        '/icons/apple-touch-icon.png',
        '/icons/icon-192.png',
        '/icons/icon-512.png',
        '/index.html',
        '/keycard.js',
        '/manifest.webmanifest',
        '/styles.css',
        '/vendor/qrcode.js',
      ]);

      await site.close();
      stopped = true;

      await page.open(`${site.origin}/`);
      assert.equal(await page.visible('#card'), true);
      assert.deepEqual(await cells(page), card.host);
      await page.click('#show-qr');
      assert.equal(await page.visible('#qr svg'), true);
      await page.click('#close-qr');

      // A partner who has the site saved can still join from a link.
      const code = encode(defaultsFor(4, 4), 555);
      await page.open(`${site.origin}/#j=${code}`);
      assert.deepEqual(await cells(page), partnerView(generate(defaultsFor(4, 4), 555)));

      // A new card can be made offline too.
      await page.click('#new');
      await page.click('#generate');
      assert.equal(await page.visible('#card'), true);
    });
  } finally {
    if (!stopped) await site.close();
  }
});
