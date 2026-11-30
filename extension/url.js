// Decides whether what you typed in a Little Window is an address or a search.
// Returns one of:
//   { kind: 'url', url }          an http(s) address to open
//   { kind: 'search', text }      text for your default search engine
//   { kind: 'unsupported', text } an address Chromarc won't open (file:, malformed https:, …)
//   null                          blank input
const WEB_SCHEMES = new Set(['http', 'https']);
const OTHER_SCHEMES = new Set([
  'about', 'blob', 'chrome', 'chrome-extension', 'data', 'edge', 'file', 'filesystem', 'ftp', 'javascript',
  'mailto', 'sms', 'tel', 'view-source', 'ws', 'wss',
]);

export function resolveInput(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;

  // A known scheme wins, even if the address has spaces in it. Other words
  // before a colon ("localhost:3000", "site:example.com") are left for below.
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(text)?.[1].toLowerCase();
  if (WEB_SCHEMES.has(scheme)) {
    const url = parse(text);
    return url?.hostname ? { kind: 'url', url: url.href } : { kind: 'unsupported', text };
  }
  if (OTHER_SCHEMES.has(scheme)) return { kind: 'unsupported', text };

  if (/\s/.test(text)) return { kind: 'search', text };

  // No scheme: treat it as an address when the host looks like one.
  const guess = parse(`http://${text}`);
  if (!guess || guess.username || guess.password) return { kind: 'search', text };
  const host = guess.hostname.replace(/\.$/, '');
  // The URL parser reads bare numbers such as a zip code ("94110") as an IP.
  if (isIPv4(host) && !/^\d+(\.\d*)+$/.test(typedHost(text))) return { kind: 'search', text };
  if (!looksLikeHost(host)) return { kind: 'search', text };

  // Pick the scheme before the final parse, so an explicit port is kept.
  const url = parse(`${isLocal(host) ? 'http' : 'https'}://${text}`);
  return url ? { kind: 'url', url: url.href } : { kind: 'search', text };
}

function parse(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

function typedHost(text) {
  return text.split(/[/?#\\]/, 1)[0].replace(/:\d*$/, '');
}

function isLocal(host) {
  return host === 'localhost' || host.endsWith('.localhost') || isIPv4(host) || host.startsWith('[');
}

function isIPv4(host) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

function looksLikeHost(host) {
  if (isLocal(host)) return true;
  const labels = host.split('.');
  if (labels.length < 2 || labels.some((label) => !label)) return false;
  const tld = labels.at(-1);
  return /^[a-z]{2,63}$/.test(tld) || /^xn--[a-z\d-]+$/.test(tld);
}
