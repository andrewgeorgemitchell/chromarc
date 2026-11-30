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

  chrome.storage.sync.get('addons').then(({ addons }) => {
    enabled = Boolean(addons?.cmdClick);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.addons) enabled = Boolean(changes.addons.newValue?.cmdClick);
  });

  window.addEventListener(
    'click',
    (event) => {
      if (!enabled || event.button !== 0 || event.defaultPrevented) return;
      const primary = isMac ? event.metaKey : event.ctrlKey;
      const other = isMac ? event.ctrlKey : event.metaKey;
      if (!primary || other || event.shiftKey || event.altKey) return;
      // After the extension is reloaded or removed, leave clicks alone.
      if (!chrome.runtime?.id) return;

      const link = event
        .composedPath()
        .find((node) => node instanceof Element && node.matches('a[href], area[href]'));
      if (!link || link.hasAttribute('download')) return;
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
      chrome.runtime.sendMessage({ target: 'background', type: 'open-little-window', url: url.href }).catch(() => {});
    },
    true,
  );
}
