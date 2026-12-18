'use strict';

// The messages Chromarc and Ren's desktop app exchange through Ren's native
// messaging host (docs/ren-bridge.md, protocol v1). A classic script on
// purpose: the service worker loads it with importScripts, and the unit tests
// load it in a node:vm context.

// One host per Ren app: Ren QA's, and the stable app's (reserved). Chromarc
// connects to each one that's installed, each on its own connection.
const REN_HOSTS = ['com.amwebdev.ren.desktop.qa.chromarc', 'com.amwebdev.ren.desktop.chromarc'];
const REN_PROTOCOL_VERSION = 1;
// Ren checks the same cap before it sends.
const REN_MAX_URL_LENGTH = 16_384;
const REN_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const REN_NONCE_PATTERN = /^ren-proof-[0-9a-f-]{36}$/;
const REN_REF_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
// Optional parts of v1 (docs/ren-bridge.md, "Profiles"). Each side lists the
// ones it understands, Chromarc in its hello and Ren in its welcome, and sends
// a message of one only when the other side listed it too. A side that lists
// none behaves exactly as plain v1.
//   profiles  Ren sends the other Chrome profiles a Little Window can reopen in
//   active    Chromarc tells Ren a window in this profile took focus
//   reopen    Chromarc asks Ren to reopen a Little Window's page in another profile
//   close     Ren asks Chromarc to close a Little Window after reopening it
const REN_FEATURES = ['profiles', 'active', 'reopen', 'close'];
// At most this many profiles in the reopen menu, each name at most this long.
const REN_MAX_PROFILES = 16;
const REN_MAX_PROFILE_NAME = 80;

// RegExp.test would turn a number or an object into a string first.
function renMatches(pattern, value) {
  return typeof value === 'string' && pattern.test(value);
}

// Checks a link Ren asks Chromarc to open. Returns { url } with the address
// normalised, or { reason }: 'length' for an address over the cap, 'scheme'
// for anything that isn't an http or https address (javascript:, file:,
// data:, chrome:, an extension page, or not an address at all).
function checkRenUrl(value) {
  if (typeof value !== 'string') return { reason: 'scheme' };
  if (value.length > REN_MAX_URL_LENGTH) return { reason: 'length' };
  let url;
  try {
    url = new URL(value);
  } catch {
    return { reason: 'scheme' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { reason: 'scheme' };
  if (url.href.length > REN_MAX_URL_LENGTH) return { reason: 'length' };
  return { url: url.href };
}

// The optional parts a welcome lists that Chromarc knows, once each, in
// Chromarc's order. Anything else, or no list at all, is none.
function parseRenFeatures(value) {
  if (!Array.isArray(value)) return [];
  return REN_FEATURES.filter((feature) => value.includes(feature));
}

// A profile name to show in a menu: control characters become spaces, runs of
// space collapse, and it's cut to REN_MAX_PROFILE_NAME. Empty when nothing is left.
function cleanProfileName(value) {
  if (typeof value !== 'string') return '';
  const name = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...name].slice(0, REN_MAX_PROFILE_NAME).join('');
}

// Checks a profiles list. Returns the profiles, or null if any entry is
// unusable (so a bad list changes nothing rather than half a menu).
function parseRenProfiles(value) {
  if (!Array.isArray(value) || value.length > REN_MAX_PROFILES) return null;
  const profiles = [];
  const ids = new Set();
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') return null;
    const name = cleanProfileName(entry.name);
    if (!renMatches(REN_REF_PATTERN, entry.id) || ids.has(entry.id) || name === '') return null;
    ids.add(entry.id);
    profiles.push({ id: entry.id, name });
  }
  return profiles;
}

// Checks one message from Ren. Returns one of:
//   { type: 'welcome', v, features }      Ren itself is attached, with the optional parts it knows
//   { type: 'detached' }                   Ren went away; its host stays connected and waits for it
//   { type: 'bye', reason }               Ren won't talk to this Chromarc; the host closes the port
//   { type: 'open', id, url, focused }    open `url` in a Little Window
//   { type: 'refuse', id, reason }        an open Chromarc won't carry out: answer a refused result
//   { type: 'prove', nonce }              write `nonce` where Ren can find this profile
//   { type: 'ping', ref }                 answer { type: 'pong', ref }
//   { type: 'profiles', profiles }        the profiles this profile's Little Windows can reopen in
//   { type: 'close', windowId }           close that Little Window (after Ren reopened its page)
//   { type: 'invalid', reason }           anything else
function parseRenMessage(message) {
  if (message === null || typeof message !== 'object' || Array.isArray(message) || typeof message.type !== 'string') {
    return { type: 'invalid', reason: 'malformed' };
  }
  switch (message.type) {
    case 'welcome':
      return Number.isInteger(message.v)
        ? { type: 'welcome', v: message.v, features: parseRenFeatures(message.features) }
        : { type: 'invalid', reason: 'malformed' };
    case 'profiles': {
      const profiles = parseRenProfiles(message.profiles);
      return profiles ? { type: 'profiles', profiles } : { type: 'invalid', reason: 'profiles' };
    }
    case 'close':
      return Number.isSafeInteger(message.windowId) && message.windowId >= 0
        ? { type: 'close', windowId: message.windowId }
        : { type: 'invalid', reason: 'window' };
    case 'detached':
      return { type: 'detached' };
    case 'bye':
      return { type: 'bye', reason: typeof message.reason === 'string' ? message.reason.slice(0, 64) : 'unknown' };
    case 'open': {
      if (!renMatches(REN_ID_PATTERN, message.id)) {
        // Echo the id back when there's a sensible one to echo, so Ren can match the answer.
        return typeof message.id === 'string' && message.id.length > 0 && message.id.length <= 256
          ? { type: 'refuse', id: message.id, reason: 'id' }
          : { type: 'invalid', reason: 'id' };
      }
      const checked = checkRenUrl(message.url);
      if (checked.reason) return { type: 'refuse', id: message.id, reason: checked.reason };
      if (message.focused !== undefined && typeof message.focused !== 'boolean') {
        return { type: 'invalid', reason: 'malformed' };
      }
      return { type: 'open', id: message.id, url: checked.url, focused: message.focused !== false };
    }
    case 'prove':
      return renMatches(REN_NONCE_PATTERN, message.nonce)
        ? { type: 'prove', nonce: message.nonce }
        : { type: 'invalid', reason: 'nonce' };
    case 'ping':
      return renMatches(REN_REF_PATTERN, message.ref) ? { type: 'ping', ref: message.ref } : { type: 'invalid', reason: 'ref' };
    default:
      return { type: 'invalid', reason: 'unknown-type' };
  }
}

// Remembers the ids of links already delivered, newest last, so a link Ren
// sends again (after a dropped connection, say) is never opened twice. Pure:
// returns the new list, or null when `id` was already there.
const REN_SEEN_LIMIT = 500;

function rememberRenId(seen, id) {
  const list = Array.isArray(seen) ? seen : [];
  if (list.includes(id)) return null;
  return [...list, id].slice(-REN_SEEN_LIMIT);
}

// What the toolbar popup shows, from each host's state:
//   'connected'  Ren is attached (it sent welcome)
//   'waiting'    a host is running but Ren isn't, or a connection is being retried
//   'version'    Ren said this Chromarc is too old or too new for it
//   'unavailable' no Ren host is installed or allows this copy of Chromarc
//   'off'        the add-on is off
function summariseRenStates(states) {
  const values = Object.values(states ?? {});
  if (values.length === 0) return 'off';
  for (const state of ['connected', 'waiting', 'version']) if (values.includes(state)) return state;
  return 'unavailable';
}
