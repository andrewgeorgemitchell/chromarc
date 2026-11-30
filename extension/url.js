// Decides whether what you typed in a Little Window is an address or a search.
// Returns one of:
//   { kind: 'url', url }         an http(s) address to open
//   { kind: 'search', text }     text for your default search engine
//   { kind: 'unsupported', text } an address Chromarc won't open (file:, ftp:, …)
//   null                         blank input
export function resolveInput(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;

  // An explicit scheme wins, even if the address has spaces in it.
  const scheme = /^([a-z][a-z\d+.-]*):\/\//i.exec(text)?.[1].toLowerCase();
  if (scheme) {
    const url = scheme === 'http' || scheme === 'https' ? parse(text) : null;
    return url?.hostname ? { kind: 'url', url: url.href } : { kind: 'unsupported', text };
  }

  if (/\s/.test(text)) return { kind: 'search', text };

  // No scheme: treat it as an address when the host looks like one. The host
  // is checked as typed, because the URL parser turns "94110" into an IP.
  const typedHost = hostAsTyped(text);
  const guess = parse(`http://${text}`);
  if (!guess || guess.username || guess.password || !looksLikeHost(typedHost)) {
    return { kind: 'search', text };
  }
  // Pick the scheme before the final parse, so an explicit port is kept.
  const url = parse(`${isLocal(typedHost) ? 'http' : 'https'}://${text}`);
  return url ? { kind: 'url', url: url.href } : { kind: 'search', text };
}

function parse(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

function hostAsTyped(text) {
  const authority = text.split(/[/?#]/, 1)[0];
  if (authority.startsWith('[')) return authority.slice(0, authority.indexOf(']') + 1);
  return authority.replace(/:\d*$/, '').toLowerCase();
}

function isLocal(host) {
  return host === 'localhost' || host.endsWith('.localhost') || isIPv4(host) || host.startsWith('[');
}

function isIPv4(host) {
  return /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(host);
}

function looksLikeHost(host) {
  if (isLocal(host)) return true;
  const labels = host.split('.');
  if (labels.length < 2 || labels.some((label) => !label)) return false;
  const tld = labels.at(-1);
  return /^\p{L}{2,63}$/u.test(tld) || /^xn--[a-z\d-]+$/i.test(tld);
}
