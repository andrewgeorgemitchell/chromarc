'use strict';

// ⌘-click add-on (Ctrl-click on Windows and Linux). Runs in web pages only
// while the add-on is on. It only looks at clicks on links with exactly that
// modifier held; other clicks, ⌘⇧-click and middle-click behave as usual.
// It can be injected twice (registered script + injection into tabs that were
// already open), so it guards against installing itself twice.
if (!globalThis.chromarcCmdClick) {
  globalThis.chromarcCmdClick = true;

  const isMac = /mac/i.test(navigator.userAgentData?.platform ?? navigator.platform);
  let enabled = false;

  // The background worker sets this from the setting and the site-access
  // permission, so revoking access switches this script off as well.
  chrome.storage.local.get('cmdClickActive').then((stored) => {
    enabled = Boolean(stored.cmdClickActive);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.cmdClickActive) enabled = Boolean(changes.cmdClickActive.newValue);
  });

  window.addEventListener(
    'click',
    (event) => {
      // isTrusted: only real clicks, never ones a page script dispatches.
      if (!enabled || !event.isTrusted || event.button !== 0 || event.defaultPrevented) return;
      const primary = isMac ? event.metaKey : event.ctrlKey;
      const other = isMac ? event.ctrlKey : event.metaKey;
      if (!primary || other || event.shiftKey || event.altKey) return;
      // After the extension is reloaded or removed, leave clicks alone.
      if (!chrome.runtime?.id) return;

      const link = event
        .composedPath()
        .find((node) => node instanceof Element && node.matches('a[href], area[href]'));
      if (!link || link.hasAttribute('download')) return;
      // "#" and "#…" links are usually buttons that a web app handles itself.
      const raw = (link.getAttribute('href') ?? '').trim();
      if (!raw || raw.startsWith('#')) return;
      const href = typeof link.href === 'string' ? link.href : link.href?.baseVal;
      let url;
      try {
        url = new URL(href, document.baseURI);
      } catch {
        return;
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

      // Stop the page's own handlers too, so a web app can't also open a tab.
      event.preventDefault();
      event.stopImmediatePropagation();
      // If the add-on was just turned off, Chromarc opens a normal background
      // tab instead. Only if Chromarc can't be reached or couldn't open
      // anything does the page open the link itself (Chrome may block that
      // once the click is stale).
      const openHere = () => window.open(url.href, '_blank', 'noopener');
      chrome.runtime
        .sendMessage({ target: 'background', type: 'open-little-window', url: url.href })
        .then((reply) => reply?.opened || openHere(), openHere);
    },
    true,
  );
}
