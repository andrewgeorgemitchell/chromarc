'use strict';

// Chromarc service worker. Classic (non-module) script on purpose: top-level
// functions are globals, which lets the end-to-end tests call them directly.

const LITTLE_PAGE = chrome.runtime.getURL('little.html');
const OFFSCREEN_PAGE = 'offscreen.html';
const LITTLE_WINDOWS_KEY = 'littleWindowIds';
const MENU_OPEN_LINK = 'open-link-in-little-window';
const MENU_TO_MAIN = 'little-window-to-main';
const SETTINGS_KEY = 'addons';
const WEB_ORIGINS = ['http://*/*', 'https://*/*'];
const CMD_CLICK_SCRIPT_ID = 'cmd-click';
const FOCUS_KEY = 'chromeFocus';
const SESSION_START_KEY = 'sessionStartedAt';
// Tabs Chrome restores in the first seconds after it starts aren't links from
// other apps.
const STARTUP_GRACE_MS = 10_000;
// A tab that appears this soon after Chrome comes to the front was opened by
// the app you were just in.
const REFOCUS_WINDOW_MS = 1_000;

// ---------------------------------------------------------------------------
// Wiring

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  createMenus();
  syncAddons();
  if (reason === chrome.runtime.OnInstalledReason.INSTALL && (await missingShortcuts()).length > 0) {
    await chrome.tabs.create({ url: chrome.runtime.getURL('setup.html') });
  }
});

chrome.runtime.onStartup.addListener(() => {
  createMenus();
  syncAddons();
});

// Session storage is empty each time Chrome starts, so the first run of this
// worker in a session records when that session began.
chrome.storage.session.get(SESSION_START_KEY).then((stored) => {
  if (!stored[SESSION_START_KEY]) chrome.storage.session.set({ [SESSION_START_KEY]: Date.now() });
});

chrome.commands.onCommand.addListener((command, tab) => {
  handleCommand(command, tab).catch((error) => console.error(`Chromarc: ${command} failed`, error));
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  handleMenuClick(info, tab).catch((error) => console.error('Chromarc: menu action failed', error));
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.target !== 'background') return;
  if (message.type === 'open-little-window') {
    // From the toolbar popup (no url) or the ⌘-click add-on (a link's url).
    if (message.url !== undefined && !isWebUrl(message.url)) return;
    openFromRequest(message.url, sender.tab).catch((error) => console.error('Chromarc: open Little Window failed', error));
    sendResponse({ ok: true });
  }
});

chrome.tabs.onCreated.addListener((tab) => {
  catchLinkFromOtherApp(tab).catch((error) => console.error('Chromarc: external link check failed', error));
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes[SETTINGS_KEY]) syncAddons();
});
chrome.permissions.onAdded.addListener(() => syncAddons());
chrome.permissions.onRemoved.addListener(() => syncAddons());

chrome.windows.onRemoved.addListener((windowId) => {
  updateLittleWindowIds((ids) => ids.filter((id) => id !== windowId)).catch(console.error);
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  noteFocus(windowId).catch(console.error);
  if (windowId !== chrome.windows.WINDOW_ID_NONE) refreshToMainMenu();
});

async function handleCommand(command, tab) {
  tab ??= await getActiveTab();
  switch (command) {
    case 'copy-url':
      return copyTabUrl(tab);
    case 'open-little-window':
      return openLittleWindow();
    case 'little-window-to-main':
      return littleWindowToMain(tab);
  }
}

async function handleMenuClick(info, tab) {
  switch (info.menuItemId) {
    case MENU_OPEN_LINK:
      if (isWebUrl(info.linkUrl)) return openLittleWindow(info.linkUrl);
      return;
    case MENU_TO_MAIN:
      return littleWindowToMain(tab);
  }
}

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_OPEN_LINK,
      title: 'Open link in Little Window',
      contexts: ['link'],
      targetUrlPatterns: ['http://*/*', 'https://*/*'],
    });
    chrome.contextMenus.create({
      id: MENU_TO_MAIN,
      title: 'Open in main window',
      contexts: ['page', 'frame', 'selection', 'link', 'image', 'video', 'audio', 'editable'],
      visible: false,
    });
  });
}

async function missingShortcuts() {
  const commands = await chrome.commands.getAll();
  return commands.filter((command) => command.name !== '_execute_action' && !command.shortcut);
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

function isWebUrl(url) {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Copy URL

async function copyTabUrl(tab) {
  if (!tab?.url) {
    await flashBadge(tab?.id, '!', '#d93025');
    return false;
  }
  try {
    await copyText(tab.url);
  } catch (error) {
    console.error('Chromarc: clipboard write failed', error);
    await flashBadge(tab.id, '!', '#d93025');
    return false;
  }
  if (!(await showToast(tab.id, 'Copied URL to clipboard'))) {
    await flashBadge(tab.id, '✓', '#1e8e3e');
  }
  return true;
}

// A service worker has no DOM, so the clipboard write happens in an offscreen
// document. That works on every page, including chrome:// pages where Chrome
// won't let an extension inject a script.
let creatingOffscreen;

async function ensureOffscreenDocument() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PAGE)],
  });
  if (contexts.length > 0) return;
  creatingOffscreen ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_PAGE,
      reasons: ['CLIPBOARD'],
      justification: 'Write the current page URL to the clipboard.',
    })
    .finally(() => {
      creatingOffscreen = undefined;
    });
  await creatingOffscreen;
}

async function copyText(text) {
  await ensureOffscreenDocument();
  const response = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'copy', text });
  if (!response?.ok) throw new Error('Offscreen document could not write to the clipboard');
}

async function showToast(tabId, message) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, func: renderToast, args: [message] });
    return true;
  } catch {
    // chrome:// pages, the Web Store and other extensions' pages can't be scripted.
    return false;
  }
}

// Runs in the page, in the extension's isolated world. Uses only CSSOM styles
// and a closed shadow root so the page's CSS and Content Security Policy can't
// block it. Best effort: a hostile page can still hide it.
function renderToast(message) {
  // The previous toast is tracked in this isolated world rather than looked up
  // by id, so the page's own elements can never be removed.
  globalThis.chromarcToast?.remove();

  const host = document.createElement('div');
  host.dataset.chromarcToast = '';
  globalThis.chromarcToast = host;
  host.style.setProperty('all', 'initial');
  Object.assign(host.style, {
    position: 'fixed',
    left: '50%',
    bottom: '24px',
    transform: 'translateX(-50%)',
    zIndex: '2147483647',
    pointerEvents: 'none',
  });

  const toast = document.createElement('div');
  toast.setAttribute('role', 'status');
  Object.assign(toast.style, {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '10px 14px',
    borderRadius: '10px',
    background: 'rgba(28, 28, 30, 0.94)',
    color: '#fff',
    font: '500 13px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.25)',
    whiteSpace: 'nowrap',
  });

  const check = document.createElement('span');
  check.textContent = '✓';
  check.style.color = '#7ee2a8';
  const label = document.createElement('span');
  label.textContent = message;
  toast.append(check, label);

  host.attachShadow({ mode: 'closed' }).append(toast);
  document.documentElement.append(host);

  const animate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (animate) {
    toast.animate(
      [
        { opacity: 0, transform: 'translateY(8px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 160, easing: 'ease-out' },
    );
  }
  const remove = () => {
    host.remove();
    if (globalThis.chromarcToast === host) globalThis.chromarcToast = undefined;
  };
  setTimeout(() => {
    if (!animate) return remove();
    const fade = toast.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'forwards' });
    fade.onfinish = remove;
  }, 1400);
}

async function flashBadge(tabId, text, color) {
  if (tabId === undefined) return;
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
    await chrome.action.setBadgeText({ tabId, text });
    setTimeout(() => chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {}), 1500);
  } catch {
    // The tab may have closed.
  }
}

// ---------------------------------------------------------------------------
// Little Window

// The ids live in session storage because Chrome stops idle service workers.
// Updates are queued so overlapping events can't drop an id.
let littleWindowQueue = Promise.resolve();

function updateLittleWindowIds(update) {
  const next = littleWindowQueue.then(async () => {
    const { [LITTLE_WINDOWS_KEY]: ids = [] } = await chrome.storage.session.get(LITTLE_WINDOWS_KEY);
    await chrome.storage.session.set({ [LITTLE_WINDOWS_KEY]: update(ids) });
  });
  littleWindowQueue = next.catch(() => {});
  return next;
}

async function getLittleWindowIds() {
  await littleWindowQueue;
  const { [LITTLE_WINDOWS_KEY]: ids = [] } = await chrome.storage.session.get(LITTLE_WINDOWS_KEY);
  return ids;
}

async function isLittleWindow(windowId) {
  return (await getLittleWindowIds()).includes(windowId);
}

async function openLittleWindow(url = LITTLE_PAGE) {
  const win = await chrome.windows.create({
    url,
    type: 'popup',
    focused: true,
    ...(await littleWindowBounds()),
  });
  await updateLittleWindowIds((ids) => [...ids, win.id]);
  refreshToMainMenu();
  return win;
}

// Centre the Little Window over the window you were using.
async function littleWindowBounds() {
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  try {
    const ref = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    if (ref.state !== 'normal' && ref.state !== 'maximized') throw new Error('unusable reference window');
    const width = clamp(Math.round(ref.width * 0.6), 480, 1100);
    const height = clamp(Math.round(ref.height * 0.75), 400, 900);
    return {
      width,
      height,
      left: Math.round(ref.left + (ref.width - width) / 2),
      top: Math.round(ref.top + (ref.height - height) / 2),
    };
  } catch {
    return { width: 900, height: 700 };
  }
}

// Chrome's docs say tabs can only move between normal windows, so this
// reopens the page in your main window and closes the Little Window. Page state such as scroll
// position or a half-filled form doesn't come along.
// (The manifest keeps Chromarc out of Incognito, so every window here belongs
// to the regular profile.)
const promoting = new Set();

async function littleWindowToMain(tab) {
  if (!tab?.url || promoting.has(tab.windowId)) return false;
  // Claimed before the first await so a double press can't open two tabs.
  promoting.add(tab.windowId);
  try {
    if (!(await isLittleWindow(tab.windowId))) return false;
    const url = tab.url.startsWith(LITTLE_PAGE) ? undefined : tab.url;
    await openInMainWindow(url, { active: true });
    await chrome.windows.remove(tab.windowId);
    return true;
  } finally {
    promoting.delete(tab.windowId);
  }
}

// Opens a tab in your main window. The tab is marked as Chromarc's own so the
// links-from-other-apps add-on doesn't send it straight back to a Little Window.
const ownTabUrls = new Set();

async function openInMainWindow(url, { active }) {
  if (url) ownTabUrls.add(new URL(url).href);
  try {
    const target = await findMainWindow();
    if (target) {
      await chrome.tabs.create({ windowId: target.id, url, active });
      if (active) await chrome.windows.update(target.id, { focused: true });
    } else {
      await chrome.windows.create({ url, type: 'normal', focused: true });
    }
  } finally {
    if (url) setTimeout(() => ownTabUrls.delete(new URL(url).href), REFOCUS_WINDOW_MS);
  }
}

async function findMainWindow() {
  try {
    return await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
  } catch {
    // No normal window has been focused yet.
    const [first] = await chrome.windows.getAll({ windowTypes: ['normal'] });
    return first;
  }
}

// "Open in main window" only shows in the right-click menu of Little Windows.
// Best effort: a right-click straight after switching windows can still see
// the old state, which is why littleWindowToMain checks the window again.
// Updates run one at a time, and each one checks whichever window is focused
// when it runs, so a slow update can't leave the item showing in the wrong
// window.
let menuQueue = Promise.resolve();

function refreshToMainMenu() {
  menuQueue = menuQueue
    .then(async () => {
      const focused = await chrome.windows.getLastFocused().catch(() => undefined);
      const visible = focused ? await isLittleWindow(focused.id) : false;
      await new Promise((resolve) =>
        chrome.contextMenus.update(MENU_TO_MAIN, { visible }, () => resolve(void chrome.runtime.lastError)),
      );
    })
    .catch(console.error);
  return menuQueue;
}

// ---------------------------------------------------------------------------
// Add-ons (off by default; each needs access to websites, which you grant when
// you turn one on in the toolbar popup)
//
// cmdClick:      ⌘-click (Ctrl-click) on a link opens it in a Little Window.
// externalLinks: links you click in other apps open in a Little Window.

async function getAddons() {
  const { [SETTINGS_KEY]: addons = {} } = await chrome.storage.sync.get(SETTINGS_KEY);
  return { cmdClick: Boolean(addons.cmdClick), externalLinks: Boolean(addons.externalLinks) };
}

function hasWebAccess() {
  return chrome.permissions.contains({ origins: WEB_ORIGINS });
}

// Registers or removes the ⌘-click script to match the setting and the
// permission. Runs one at a time.
let addonQueue = Promise.resolve();

function syncAddons() {
  addonQueue = addonQueue
    .then(async () => {
      const want = (await getAddons()).cmdClick && (await hasWebAccess());
      const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [CMD_CLICK_SCRIPT_ID] });
      if (want && registered.length === 0) {
        await chrome.scripting.registerContentScripts([
          {
            id: CMD_CLICK_SCRIPT_ID,
            js: ['cmd-click.js'],
            matches: WEB_ORIGINS,
            allFrames: true,
            runAt: 'document_start',
          },
        ]);
        await injectIntoOpenTabs();
      } else if (!want && registered.length > 0) {
        // Scripts already in open pages turn themselves off when the setting
        // changes; they're gone on the next load.
        await chrome.scripting.unregisterContentScripts({ ids: [CMD_CLICK_SCRIPT_ID] });
      }
    })
    .catch((error) => console.error('Chromarc: add-on sync failed', error));
  return addonQueue;
}

// So ⌘-click works in tabs you already have open, without reloading them.
async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({ url: WEB_ORIGINS });
  await Promise.all(
    tabs.map((tab) =>
      chrome.scripting
        .executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['cmd-click.js'] })
        .catch(() => {}),
    ),
  );
}

// A link from a page's ⌘-click, or the popup's button. A ⌘-click inside a
// Little Window opens a background tab in your main window instead, like
// ⌘-click does normally.
async function openFromRequest(url, senderTab) {
  if (url && senderTab && (await isLittleWindow(senderTab.windowId))) {
    return openInMainWindow(url, { active: false });
  }
  return openLittleWindow(url);
}

async function noteFocus(windowId) {
  await chrome.storage.session.set({
    [FOCUS_KEY]: { focused: windowId !== chrome.windows.WINDOW_ID_NONE, at: Date.now() },
  });
}

// Chrome doesn't say where a new tab came from. A link clicked in another app
// shows up as a tab that no other tab opened, created while Chrome was in the
// background or within a moment of it coming to the front. Restored tabs at
// startup and tabs Chromarc opens itself are skipped.
async function catchLinkFromOtherApp(tab) {
  const createdAt = Date.now();
  if (tab.openerTabId !== undefined) return false;
  const url = tab.pendingUrl || tab.url;
  if (!isWebUrl(url) || ownTabUrls.has(url)) return false;
  if (!(await getAddons()).externalLinks) return false;

  const stored = await chrome.storage.session.get([FOCUS_KEY, SESSION_START_KEY]);
  const sessionStart = stored[SESSION_START_KEY];
  if (!sessionStart || createdAt - sessionStart < STARTUP_GRACE_MS) return false;
  const focus = stored[FOCUS_KEY];
  if (!focus || (focus.focused && createdAt - focus.at > REFOCUS_WINDOW_MS)) return false;

  const win = await chrome.windows.get(tab.windowId).catch(() => undefined);
  if (win?.type !== 'normal') return false;

  await openLittleWindow(url);
  await chrome.tabs.remove(tab.id).catch(() => {});
  return true;
}
