import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT,
  ASSASSIN,
  BYSTANDER,
  MAX_SIZE,
  MIN_SIZE,
  STANDARD,
  breakdown,
  clampDependents,
  codeFromHash,
  decode,
  defaultsFor,
  encode,
  generate,
  randomSeed,
  step,
  validate,
  viewFor,
} from '../public/keycard.js';

const FIELDS = ['rows', 'cols', 'agents', 'assassins', 'shared', 'assassinAgents', 'assassinBoth'];
const LETTER = { [AGENT]: 'A', [ASSASSIN]: 'X', [BYSTANDER]: '.' };
const letters = (side) => side.map((type) => LETTER[type]).join('');

const count = (arr, type) => arr.filter((x) => x === type).length;
const pairCount = (card, host, partner) =>
  card.host.filter((x, i) => x === host && card.partner[i] === partner).length;

function assertMatchesSettings(s, seed) {
  const card = generate(s, seed);
  const b = breakdown(s);
  assert.equal(card.host.length, s.rows * s.cols);
  assert.equal(card.partner.length, s.rows * s.cols);
  for (const side of [card.host, card.partner]) {
    assert.equal(count(side, AGENT), s.agents);
    assert.equal(count(side, ASSASSIN), s.assassins);
    assert.equal(count(side, BYSTANDER), b.bystandersPerSide);
  }
  assert.equal(pairCount(card, AGENT, AGENT), s.shared);
  assert.equal(pairCount(card, AGENT, ASSASSIN), s.assassinAgents);
  assert.equal(pairCount(card, ASSASSIN, AGENT), s.assassinAgents);
  assert.equal(pairCount(card, ASSASSIN, ASSASSIN), s.assassinBoth);
  assert.equal(pairCount(card, BYSTANDER, BYSTANDER), b.bystanderBystander);
  const agentsToFind = card.host.filter((x, i) => x === AGENT || card.partner[i] === AGENT).length;
  assert.equal(agentsToFind, b.totalAgents);
}

test('standard card matches the published rules', () => {
  assert.equal(validate(STANDARD), null);
  const b = breakdown(STANDARD);
  assert.deepEqual(
    [b.agentAgent, b.agentAssassin, b.agentBystander, b.assassinAssassin, b.assassinBystander, b.bystanderBystander],
    [3, 1, 5, 1, 1, 7],
  );
  assert.equal(b.totalAgents, 15);
  assert.equal(b.bystandersPerSide, 13);
  for (let seed = 0; seed < 200; seed++) assertMatchesSettings(STANDARD, seed);
});

test('recommended settings are valid for every grid size', () => {
  assert.deepEqual(defaultsFor(5, 5), { ...STANDARD });
  for (let rows = MIN_SIZE; rows <= MAX_SIZE; rows++) {
    for (let cols = MIN_SIZE; cols <= MAX_SIZE; cols++) {
      const s = defaultsFor(rows, cols);
      assert.equal(validate(s), null, `${rows}x${cols}`);
      assertMatchesSettings(s, rows * 100 + cols);
    }
  }
});

test('custom settings produce matching cards', () => {
  const custom = [
    { rows: 3, cols: 3, agents: 4, assassins: 0, shared: 0, assassinAgents: 0, assassinBoth: 0 },
    { rows: 4, cols: 6, agents: 10, assassins: 4, shared: 2, assassinAgents: 2, assassinBoth: 2 },
    { rows: 8, cols: 8, agents: 30, assassins: 2, shared: 0, assassinAgents: 2, assassinBoth: 0 },
    { rows: 3, cols: 3, agents: 9, assassins: 0, shared: 9, assassinAgents: 0, assassinBoth: 0 },
  ];
  for (const s of custom) {
    assert.equal(validate(s), null);
    for (let seed = 1; seed <= 20; seed++) assertMatchesSettings(s, seed);
  }
});

test('impossible settings are rejected', () => {
  assert.ok(validate({ ...STANDARD, shared: 9 })); // shared + assassinAgents > agents
  assert.ok(validate({ ...STANDARD, assassinBoth: 3 })); // overlaps exceed assassins
  assert.ok(validate({ ...STANDARD, agents: 20, shared: 0 })); // does not fit in 25 squares
  assert.ok(validate({ ...STANDARD, rows: 2 }));
  assert.ok(validate({ ...STANDARD, cols: 9 }));
  assert.ok(validate({ ...STANDARD, agents: 0, shared: 0, assassinAgents: 0 }));
  assert.ok(validate({ ...STANDARD, agents: 2.5 }));
  assert.throws(() => generate({ ...STANDARD, shared: 9 }, 1));
});

test('clampDependents pulls overlaps inside their parents', () => {
  const s = clampDependents({ ...STANDARD, agents: 2, assassins: 1 });
  assert.equal(validate(s), null);
  assert.ok(s.shared + s.assassinAgents <= s.agents);
  assert.ok(s.assassinAgents + s.assassinBoth <= s.assassins);
});

test('generation is deterministic and seeds give different cards', () => {
  assert.deepEqual(generate(STANDARD, 12345), generate(STANDARD, 12345));
  const distinct = new Set();
  for (let seed = 0; seed < 100; seed++) distinct.add(generate(STANDARD, seed).host.join());
  assert.ok(distinct.size > 95);
});

test('the joining player sees the partner side rotated 180 degrees', () => {
  const s = defaultsFor(4, 6);
  const card = generate(s, 777);
  assert.deepEqual(viewFor(s, 777, 'host'), card.host);
  const joined = viewFor(s, 777, 'join');
  const last = s.rows * s.cols - 1;
  joined.forEach((type, i) => assert.equal(type, card.partner[last - i]));
});

test('share codes round-trip', () => {
  for (const seed of [0, 1, 36, 0x7fffffff, 0xffffffff]) {
    for (const s of [STANDARD, defaultsFor(3, 8), defaultsFor(8, 8)]) {
      const decoded = decode(encode(s, seed));
      assert.deepEqual(decoded, { settings: { ...s }, seed });
    }
  }
  const seed = randomSeed();
  assert.ok(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff);
  assert.equal(decode(encode(STANDARD, seed)).seed, seed);
});

test('bad share codes are rejected', () => {
  const good = encode(STANDARD, 42);
  assert.equal(decode(''), null);
  assert.equal(decode(null), null);
  assert.equal(decode('hello'), null);
  assert.equal(decode(good.replace(/^1\./, '2.')), null); // unknown format
  assert.equal(decode(good + '.1'), null); // too many parts
  assert.equal(decode('1.5.5.9.3.9.1.1.a'), null); // impossible settings
  assert.equal(decode('1.5.5.9.3.3.1.1.zzzzzzz'), null); // seed out of range
  assert.equal(decode('1.5.5.-9.3.3.1.1.a'), null);
  assert.equal(decode('1.5.5.9.3.3.1.1.A!'), null);
});

test('join links are parsed without throwing on malformed input', () => {
  const code = encode(STANDARD, 99);
  assert.equal(codeFromHash(`#j=${code}`), code);
  assert.equal(codeFromHash(''), null);
  assert.equal(codeFromHash('#other'), null);
  assert.equal(codeFromHash('#j='), null);
  // Broken percent sequences used to crash the page; now they are just invalid codes.
  for (const bad of ['#j=%E0%A4%A', '#j=%', '#j=%zz', '#j=<script>alert(1)</script>']) {
    assert.equal(decode(codeFromHash(bad)), null);
  }
});

// Two phones may run different cached versions of the site, so a share code
// must keep producing the same card. If this fails, generation changed: bump
// FORMAT and keep the old path for old codes instead of updating these values.
test('format 1 share codes keep producing the same cards', () => {
  assert.equal(encode(STANDARD, 12345), '1.5.5.9.3.3.1.1.9ix');
  const standard = generate(STANDARD, 12345);
  assert.equal(letters(standard.host), 'A..AA.AAXA...X..X.AA...A.');
  assert.equal(letters(standard.partner), 'A...X...AAAA.X...AA.AXA..');
  const wide = generate(defaultsFor(3, 8), 0xffffffff);
  assert.equal(letters(wide.host), 'AA.AA.AAA......AA..X.XX.');
  assert.equal(letters(wide.partner), '..AXA.A..A...XAA.AA..XA.');
});

test('generation does not change the settings it is given', () => {
  const s = Object.freeze({ ...STANDARD });
  generate(s, 1);
  viewFor(s, 1, 'join');
  assert.deepEqual(s, { ...STANDARD });
});

test('every square is used about equally often for each kind', () => {
  const runs = 4000;
  const agents = new Array(25).fill(0);
  const assassins = new Array(25).fill(0);
  for (let seed = 0; seed < runs; seed++) {
    generate(STANDARD, seed).host.forEach((type, i) => {
      if (type === AGENT) agents[i]++;
      if (type === ASSASSIN) assassins[i]++;
    });
  }
  // Expected per square: 9/25 and 3/25 of the runs. The bounds are far wider
  // than chance allows, so this only fails if the shuffle is really biased.
  for (let i = 0; i < 25; i++) {
    assert.ok(Math.abs(agents[i] - (runs * 9) / 25) < 150, `agents at square ${i}: ${agents[i]}`);
    assert.ok(Math.abs(assassins[i] - (runs * 3) / 25) < 110, `assassins at square ${i}: ${assassins[i]}`);
  }
});

test('the joining player sees each square from the opposite seat', () => {
  for (const [rows, cols] of [[3, 8], [8, 3], [5, 5], [4, 6]]) {
    const s = defaultsFor(rows, cols);
    const card = generate(s, 2024);
    const joined = viewFor(s, 2024, 'join');
    assert.equal(joined.length, rows * cols);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        // The host's square (r, c) is at the mirrored row and column for the partner.
        const seenAt = (rows - 1 - r) * cols + (cols - 1 - c);
        assert.equal(joined[seenAt], card.partner[r * cols + c], `${rows}x${cols} at ${r},${c}`);
      }
    }
  }
  // Anything other than 'join' is the host.
  assert.deepEqual(viewFor(STANDARD, 5, undefined), generate(STANDARD, 5).host);
});

test('breakdown adds up for every recommended grid', () => {
  for (let rows = MIN_SIZE; rows <= MAX_SIZE; rows++) {
    for (let cols = MIN_SIZE; cols <= MAX_SIZE; cols++) {
      const s = defaultsFor(rows, cols);
      const b = breakdown(s);
      const squares =
        b.agentAgent +
        2 * b.agentAssassin +
        2 * b.agentBystander +
        b.assassinAssassin +
        2 * b.assassinBystander +
        b.bystanderBystander;
      assert.equal(squares, rows * cols, `${rows}x${cols}`);
      assert.equal(b.cells, rows * cols);
      assert.equal(b.bystandersPerSide, rows * cols - s.agents - s.assassins);
      assert.equal(b.totalAgents, 2 * s.agents - s.shared);
    }
  }
});

test('validate explains what is wrong', () => {
  assert.match(validate({ ...STANDARD, agents: 2.5 }), /agents must be a whole number/);
  assert.match(validate({ ...STANDARD, shared: -1 }), /shared must be a whole number/);
  assert.match(validate({ ...STANDARD, cols: undefined }), /cols must be a whole number/);
  assert.match(validate({ ...STANDARD, rows: 2 }), /rows must be 3-8/);
  assert.match(validate({ ...STANDARD, cols: 9 }), /cols must be 3-8/);
  assert.match(validate({ ...STANDARD, agents: 0, shared: 0, assassinAgents: 0 }), /at least 1 agent/);
  assert.match(validate({ ...STANDARD, shared: 9 }), /overlapping agents/);
  assert.match(validate({ ...STANDARD, assassinBoth: 3 }), /overlapping assassins/);
  assert.match(validate({ ...STANDARD, agents: 20, shared: 0 }), /Not enough squares/);
  assert.match(validate({}), /rows must be a whole number/);
});

test('a grid stepper loads the recommended counts for the new size', () => {
  const custom = { ...STANDARD, agents: 7, shared: 1 };
  assert.deepEqual(step(custom, 'rows', 1), defaultsFor(6, 5));
  assert.deepEqual(step(custom, 'cols', -1), defaultsFor(5, 4));
  assert.equal(step(defaultsFor(MIN_SIZE, 5), 'rows', -1), null);
  assert.equal(step(defaultsFor(MAX_SIZE, 5), 'rows', 1), null);
  assert.equal(step(defaultsFor(5, MIN_SIZE), 'cols', -1), null);
  assert.equal(step(defaultsFor(5, MAX_SIZE), 'cols', 1), null);
});

test('a count stepper changes one count and keeps the card buildable', () => {
  assert.deepEqual(step(STANDARD, 'agents', 1), { ...STANDARD, agents: 10 });
  assert.deepEqual(step(STANDARD, 'assassinBoth', -1), { ...STANDARD, assassinBoth: 0 });
  // Counts stop at zero, and a side always keeps one agent.
  assert.equal(step({ ...STANDARD, assassinBoth: 0 }, 'assassinBoth', -1), null);
  assert.equal(step({ ...STANDARD, agents: 1, shared: 0, assassinAgents: 0 }, 'agents', -1), null);
  // An overlap cannot grow past what it overlaps.
  assert.equal(step({ ...STANDARD, shared: 8 }, 'shared', 1), null);
  assert.equal(step({ ...STANDARD, assassinBoth: 2 }, 'assassinBoth', 1), null);
  assert.equal(step({ ...STANDARD, assassinAgents: 3, assassinBoth: 0 }, 'assassinAgents', 1), null);
  // Raising "assassin hiding an agent" takes room from the other overlaps.
  assert.deepEqual(step({ ...STANDARD, assassinAgents: 2 }, 'assassinAgents', 1), {
    ...STANDARD,
    assassinAgents: 3,
    assassinBoth: 0,
  });
  assert.deepEqual(step({ ...STANDARD, shared: 8 }, 'assassinAgents', 1), {
    ...STANDARD,
    shared: 7,
    assassinAgents: 2,
  });
  // The grid can run out of squares.
  const full = { rows: 3, cols: 3, agents: 4, assassins: 0, shared: 0, assassinAgents: 0, assassinBoth: 0 };
  assert.equal(validate(full), null);
  assert.equal(step({ ...full, agents: 5, shared: 1 }, 'agents', 1), null);
  // Lowering a count pulls its overlaps down with it.
  assert.deepEqual(step({ ...STANDARD, shared: 8 }, 'agents', -1), { ...STANDARD, agents: 8, shared: 7 });
  assert.deepEqual(step({ ...STANDARD, assassins: 2 }, 'assassins', -1), {
    ...STANDARD,
    assassins: 1,
    assassinBoth: 0,
  });
  // The settings passed in are left alone.
  const frozen = Object.freeze({ ...STANDARD });
  step(frozen, 'agents', -1);
  assert.deepEqual(frozen, { ...STANDARD });
});

test('no sequence of stepper taps reaches settings that cannot be built', () => {
  // Explore every setting reachable by tapping on two small grids, plus a
  // long random walk across all sizes.
  for (const start of [defaultsFor(3, 3), defaultsFor(3, 4)]) {
    const seen = new Set([JSON.stringify(start)]);
    const queue = [start];
    while (queue.length) {
      const s = queue.pop();
      for (const key of FIELDS.slice(2)) {
        for (const delta of [-1, 1]) {
          const next = step(s, key, delta);
          if (!next) continue;
          assert.equal(validate(next), null, JSON.stringify(next));
          assert.equal(next[key], s[key] + delta);
          const id = JSON.stringify(next);
          if (!seen.has(id)) {
            seen.add(id);
            queue.push(next);
          }
        }
      }
    }
    assert.ok(seen.size > 20);
  }
  let s = { ...STANDARD };
  let state = 1;
  const pick = (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % n;
  };
  for (let i = 0; i < 20000; i++) {
    const next = step(s, FIELDS[pick(FIELDS.length)], pick(2) ? 1 : -1);
    if (!next) continue;
    assert.equal(validate(next), null, JSON.stringify(next));
    s = next;
  }
  assertMatchesSettings(s, 1);
});

test('share codes tolerate case and surrounding spaces only', () => {
  const code = encode(STANDARD, 0xabcdef12);
  const expected = { settings: { ...STANDARD }, seed: 0xabcdef12 };
  assert.deepEqual(decode(code.toUpperCase()), expected);
  assert.deepEqual(decode(`  ${code}\n`), expected);
  assert.equal(decode(code.replace(/\./g, ',')), null);
  assert.equal(decode(code.slice(0, code.lastIndexOf('.'))), null); // seed missing
  assert.equal(decode(`${code.slice(0, code.lastIndexOf('.'))}.`), null); // seed empty
  assert.equal(decode('1.5.5.9.3.3.1.1.1z141z4'), null); // one past the largest seed
  assert.deepEqual(decode('1.5.5.9.3.3.1.1.1z141z3'), { settings: { ...STANDARD }, seed: 0xffffffff });
  assert.equal(decode('1.5.5.9.3.3.1.1000.a'), null); // count too long
  assert.equal(decode('1.5.5.9.3.3.1.1.5.a'), null); // extra field
  assert.equal(decode(12345), null);
  assert.equal(decode(undefined), null);
});

test('every share code a phone can produce opens the same card', () => {
  for (let rows = MIN_SIZE; rows <= MAX_SIZE; rows++) {
    for (let cols = MIN_SIZE; cols <= MAX_SIZE; cols++) {
      const s = defaultsFor(rows, cols);
      const seed = randomSeed();
      const code = encode(s, seed);
      assert.match(code, /^[0-9a-z.]+$/); // safe in a link without escaping
      const decoded = decode(codeFromHash(`#j=${code}`));
      assert.deepEqual(generate(decoded.settings, decoded.seed), generate(s, seed));
    }
  }
});

test('random seeds differ', () => {
  const seeds = new Set();
  for (let i = 0; i < 50; i++) seeds.add(randomSeed());
  assert.ok(seeds.size > 45);
});
