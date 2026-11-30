// Decides whether what you typed in a Little Window is an address or a search.
// Returns { kind: 'url', url } or { kind: 'search', text }, or null for blank input.
export function resolveInput(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  if (/\s/.test(text)) return { kind: 'search', text };

  const direct = parse(text);
  if (direct && (direct.protocol === 'http:' || direct.protocol === 'https:') && direct.hostname) {
    return { kind: 'url', url: direct.href };
  }

  // No scheme: treat it as an address when the host looks like one.
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(text)) {
    const guess = parse(`http://${text}`);
    if (guess && !guess.username && !guess.password && looksLikeHost(guess.hostname)) {
      if (!isLocal(guess.hostname)) guess.protocol = 'https:';
      return { kind: 'url', url: guess.href };
    }
  }

  return { kind: 'search', text };
}

function parse(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

function isLocal(hostname) {
  return hostname === 'localhost' || hostname.endsWith('.localhost') || isIPv4(hostname) || hostname.startsWith('[');
}

function isIPv4(hostname) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
}

function looksLikeHost(hostname) {
  if (isLocal(hostname)) return true;
  const labels = hostname.split('.');
  if (labels.length < 2 || labels.some((label) => !label)) return false;
  const tld = labels.at(-1);
  return /^[a-z]{2,63}$/i.test(tld) || /^xn--[a-z\d-]+$/i.test(tld);
}
