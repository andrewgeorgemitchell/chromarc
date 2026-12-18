import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// ren-bridge.js is a classic script the service worker loads with
// importScripts, so it's run here the same way: in a context of its own.
const context = vm.createContext({ URL });
vm.runInContext(readFileSync(new URL('../../extension/ren-bridge.js', import.meta.url), 'utf8'), context);
const { parseRenMessage, rememberRenId, summariseRenStates } = context;
// Objects from the vm context have its own prototypes, which deepEqual checks.
const plain = (value) => JSON.parse(JSON.stringify(value));
const parse = (message) => plain(parseRenMessage(message));
const ID = 'link-0001';

test('Chromarc connects to Ren QA and the stable app, in that order', () => {
  assert.deepEqual(plain(vm.runInContext('REN_HOSTS', context)), [
    'com.amwebdev.ren.desktop.qa.chromarc',
    'com.amwebdev.ren.desktop.chromarc',
  ]);
});

test("the manifest key pins the id Ren's host allows", () => {
  const { key } = JSON.parse(readFileSync(new URL('../../extension/manifest.json', import.meta.url), 'utf8'));
  const hash = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  const id = [...hash].map((h) => String.fromCharCode(97 + Number.parseInt(h, 16))).join('');
  assert.equal(id, 'ggohiddjefdkdnidjidppfmignmgkglc');
});

test('an open with an id and a web address is accepted, normalised and focused by default', () => {
  assert.deepEqual(parse({ type: 'open', id: ID, url: 'https://example.com/a?b=1#c' }), {
    type: 'open',
    id: ID,
    url: 'https://example.com/a?b=1#c',
    focused: true,
  });
  assert.deepEqual(parse({ type: 'open', id: 'A_b-9xyz', url: 'HTTP://Example.com' }), {
    type: 'open',
    id: 'A_b-9xyz',
    url: 'http://example.com/',
    focused: true,
  });
  assert.equal(parse({ type: 'open', id: ID, url: 'https://example.com/', focused: false }).focused, false);
});

test('an open for anything but an http(s) page is refused as scheme', () => {
  for (const url of [
    'javascript:alert(1)',
    'file:///etc/hosts',
    'data:text/html,hi',
    'chrome://settings',
    'chrome-extension://abc/little.html',
    'ftp://example.com/',
    'not a url',
    '',
    42,
    undefined,
  ]) {
    assert.deepEqual(parse({ type: 'open', id: ID, url }), { type: 'refuse', id: ID, reason: 'scheme' }, String(url));
  }
});

test('an address over 16384 characters is refused as length', () => {
  const at = (length) => `https://example.com/${'a'.repeat(length - 'https://example.com/'.length)}`;
  assert.equal(parse({ type: 'open', id: ID, url: at(16_384) }).type, 'open');
  assert.deepEqual(parse({ type: 'open', id: ID, url: at(16_385) }), { type: 'refuse', id: ID, reason: 'length' });
});

test('ids are 8 to 64 letters, digits, - or _; others are refused as id', () => {
  assert.equal(parse({ type: 'open', id: 'a'.repeat(8), url: 'https://example.com/' }).type, 'open');
  assert.equal(parse({ type: 'open', id: 'a'.repeat(64), url: 'https://example.com/' }).type, 'open');
  for (const id of ['a'.repeat(7), 'a'.repeat(65), 'has space1', 'a/b/c/d/e', 'link-é001']) {
    assert.deepEqual(parse({ type: 'open', id, url: 'https://example.com/' }), { type: 'refuse', id, reason: 'id' }, id);
  }
  // Nothing sensible to echo back.
  for (const id of [undefined, '', 12345678, {}, 'x'.repeat(257)]) {
    assert.deepEqual(parse({ type: 'open', id, url: 'https://example.com/' }), { type: 'invalid', reason: 'id' });
  }
});

test('a non-boolean focused is malformed', () => {
  assert.deepEqual(parse({ type: 'open', id: ID, url: 'https://example.com/', focused: 'no' }), {
    type: 'invalid',
    reason: 'malformed',
  });
});

test('welcome, detached and bye', () => {
  assert.deepEqual(parse({ type: 'welcome', v: 1 }), { type: 'welcome', v: 1, features: [] });
  assert.deepEqual(parse({ type: 'welcome' }), { type: 'invalid', reason: 'malformed' });
  assert.deepEqual(parse({ type: 'detached' }), { type: 'detached' });
  assert.deepEqual(parse({ type: 'bye', reason: 'version' }), { type: 'bye', reason: 'version' });
  assert.deepEqual(parse({ type: 'bye' }), { type: 'bye', reason: 'unknown' });
});

test('prove takes only a Ren proof nonce; ping takes a short ref', () => {
  const nonce = 'ren-proof-0b5c3d2e-6a1f-4c3b-9d7e-2f8a1b4c5d6e';
  assert.deepEqual(parse({ type: 'prove', nonce }), { type: 'prove', nonce });
  for (const bad of ['n0nce', `${nonce}x`, '../ren-proof-x', 7]) {
    assert.deepEqual(parse({ type: 'prove', nonce: bad }), { type: 'invalid', reason: 'nonce' }, String(bad));
  }
  assert.deepEqual(parse({ type: 'ping', ref: 'r1' }), { type: 'ping', ref: 'r1' });
  assert.deepEqual(parse({ type: 'ping' }), { type: 'invalid', reason: 'ref' });
});

test("Chromarc offers the optional profile parts, and a welcome keeps only the ones it knows", () => {
  assert.deepEqual(plain(vm.runInContext('REN_FEATURES', context)), ['profiles', 'active', 'reopen', 'close']);
  assert.deepEqual(parse({ type: 'welcome', v: 1, features: ['close', 'reopen', 'teleport', 'reopen', 7] }), {
    type: 'welcome',
    v: 1,
    features: ['reopen', 'close'],
  });
  for (const features of [undefined, 'reopen', { reopen: true }, null]) {
    assert.deepEqual(parse({ type: 'welcome', v: 1, features }).features, [], JSON.stringify(features));
  }
});

test('profiles: up to 16, each with a short id and a name, cleaned for a menu', () => {
  assert.deepEqual(
    parse({
      type: 'profiles',
      profiles: [
        { id: 'p1', name: 'Work' },
        { id: 'p_2', name: '  Home\n\t(andrew@example.com)\u0007 ', extra: 'ignored' },
      ],
    }),
    {
      type: 'profiles',
      profiles: [
        { id: 'p1', name: 'Work' },
        { id: 'p_2', name: 'Home (andrew@example.com)' },
      ],
    },
  );
  assert.deepEqual(parse({ type: 'profiles', profiles: [] }), { type: 'profiles', profiles: [] });
  assert.equal(parse({ type: 'profiles', profiles: [{ id: 'p', name: 'x'.repeat(200) }] }).profiles[0].name.length, 80);
  const many = Array.from({ length: 17 }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
  assert.equal(parse({ type: 'profiles', profiles: many.slice(0, 16) }).profiles.length, 16);
  for (const profiles of [
    many,
    undefined,
    'Work',
    [{ id: 'has space', name: 'A' }],
    [{ id: 'p1', name: 'A' }, { id: 'p1', name: 'B' }],
    [{ id: 'p1', name: ' \n ' }],
    [{ id: 'p1' }],
    [null],
    [{ id: 'x'.repeat(65), name: 'A' }],
  ]) {
    assert.deepEqual(parse({ type: 'profiles', profiles }), { type: 'invalid', reason: 'profiles' }, JSON.stringify(profiles));
  }
});

test('close takes one window id', () => {
  assert.deepEqual(parse({ type: 'close', windowId: 42 }), { type: 'close', windowId: 42 });
  for (const windowId of [undefined, -1, 1.5, '42', Number.MAX_SAFE_INTEGER + 1]) {
    assert.deepEqual(parse({ type: 'close', windowId }), { type: 'invalid', reason: 'window' }, String(windowId));
  }
});

test('anything else is invalid', () => {
  for (const message of [null, undefined, 'open', 3, [], {}, { type: 7 }]) {
    assert.deepEqual(parse(message), { type: 'invalid', reason: 'malformed' }, JSON.stringify(message));
  }
  assert.deepEqual(parse({ type: 'closeAll' }), { type: 'invalid', reason: 'unknown-type' });
});

test('a delivered id is remembered once, and the list keeps the last 500', () => {
  const first = rememberRenId(undefined, 'a');
  assert.deepEqual(plain(first), ['a']);
  assert.equal(rememberRenId(first, 'a'), null);
  let seen = [];
  for (let i = 0; i < 600; i += 1) seen = rememberRenId(seen, `id${i}`);
  assert.equal(seen.length, 500);
  assert.equal(seen[0], 'id100');
  assert.equal(rememberRenId(seen, 'id599'), null);
});

test("the popup shows the best of the hosts' states", () => {
  assert.equal(summariseRenStates({}), 'off');
  assert.equal(summariseRenStates({ qa: 'unavailable', stable: 'unavailable' }), 'unavailable');
  assert.equal(summariseRenStates({ qa: 'waiting', stable: 'unavailable' }), 'waiting');
  assert.equal(summariseRenStates({ qa: 'connected', stable: 'waiting' }), 'connected');
  assert.equal(summariseRenStates({ qa: 'version', stable: 'unavailable' }), 'version');
});
