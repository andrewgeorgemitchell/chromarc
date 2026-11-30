// Decides whether what you typed in a Little Window is an address or a search.
// Returns one of:
//   { kind: 'url', url }          an http(s) address to open
//   { kind: 'search', text }      text for your default search engine
//   { kind: 'unsupported', text } an address Chromarc won't open (file:, ftp://, malformed https:, …)
//   null                          blank input
//
// Design: input only opens as a page when it matches the grammar below. Text
// that doesn't match is searched. The URL parser runs only after that, to
// normalise an address already known to be one; its guesses ("94110" as an IP,
// a leading "/" dropped) never decide what opens. As a second check, the
// parsed host must still be the same kind of host the grammar matched, since
// the parser drops some invisible characters.

const LABEL = String.raw`[\p{L}\p{N}\p{M}](?:[\p{L}\p{N}\p{M}-]*[\p{L}\p{N}\p{M}])?`;
const TLD = String.raw`(?:\p{L}[\p{L}\p{M}]+|xn--[a-z\d-]+)`;
const DOMAIN = String.raw`(?:${LABEL}[.。])+${TLD}[.。]?`;
const LOCALHOST = String.raw`(?:${LABEL}\.)*localhost\.?`;
const OCTET = String.raw`(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)`;
const IPV4 = String.raw`${OCTET}(?:\.${OCTET}){3}`;
const IPV6 = String.raw`\[[\da-f:.]+\]`;

// host, optional :port, then nothing or a path/query/fragment.
const BARE_ADDRESS = new RegExp(
  String.raw`^(?<host>${LOCALHOST}|${IPV4}|${IPV6}|${DOMAIN})(?::\d{1,5})?(?:[/?#]\S*)?$`,
  'iu',
);
const HOST_KINDS = [
  ['localhost', new RegExp(String.raw`^${LOCALHOST}$`, 'iu')],
  ['ipv4', new RegExp(String.raw`^${IPV4}$`, 'iu')],
  ['ipv6', new RegExp(String.raw`^${IPV6}$`, 'iu')],
  ['domain', new RegExp(String.raw`^${DOMAIN}$`, 'iu')],
];

// Schemes recognised even without "//", so "file:/x" is refused rather than
// searched. Any scheme written with "//" is recognised whatever it is.
const OTHER_SCHEMES = new Set([
  'about', 'blob', 'chrome', 'chrome-extension', 'data', 'edge', 'file', 'filesystem', 'ftp', 'javascript',
  'mailto', 'sms', 'tel', 'view-source', 'ws', 'wss',
]);

export function resolveInput(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;

  const match = /^([a-z][a-z\d+.-]*):(\/\/)?/i.exec(text);
  const scheme = match?.[1].toLowerCase();
  const hasSlashes = Boolean(match?.[2]);

  if (scheme === 'http' || scheme === 'https') {
    if (hasSlashes) {
      // A full address you typed or pasted; spaces in the path are fine.
      const url = parse(text);
      return url?.hostname ? { kind: 'url', url: url.href } : { kind: 'unsupported', text };
    }
    // "https:example.com/x": the rest must be a bare address.
    const url = toUrl(text.slice(match[0].length), scheme);
    return url ? { kind: 'url', url } : { kind: 'unsupported', text };
  }
  if (hasSlashes || OTHER_SCHEMES.has(scheme)) return { kind: 'unsupported', text };

  // No scheme ("localhost:3000" and "site:example.com" land here too).
  const url = toUrl(text);
  return url ? { kind: 'url', url } : { kind: 'search', text };
}

// Returns the normalised address, or null if `address` isn't one. Without a
// scheme, local hosts get http and everything else https.
function toUrl(address, scheme) {
  const bare = BARE_ADDRESS.exec(address);
  if (!bare) return null;
  const parsed = parse(`http://${address}`);
  const kind = hostKind(bare.groups.host.replace(/。/g, '.'));
  if (!parsed || hostKind(parsed.hostname) !== kind) return null;
  const url = parse(`${scheme ?? (kind === 'domain' ? 'https' : 'http')}://${address}`);
  return url?.href ?? null;
}

function hostKind(host) {
  return HOST_KINDS.find(([, pattern]) => pattern.test(host))?.[0];
}

function parse(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}
