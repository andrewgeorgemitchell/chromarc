'use strict';

// Chromarc service worker. Classic (non-module) script on purpose: top-level
// functions are globals, which lets the end-to-end tests call them directly.

importScripts('ren-bridge.js');

const LITTLE_PAGE = chrome.runtime.getURL('little.html');
const OFFSCREEN_PAGE = 'offscreen.html';
const LITTLE_WINDOWS_KEY = 'littleWindowIds';
const MENU_OPEN_LINK = 'open-link-in-little-window';
const MENU_TO_MAIN = 'little-window-to-main';
// "Reopen in another Chrome profile", and one item under it per profile Ren
// lists (`reopen-in-profile:<host index>:<profile id>`).
const MENU_REOPEN = 'reopen-in-profile';
const MENU_REOPEN_ITEM = `${MENU_REOPEN}:`;
const PAGE_MENU_CONTEXTS = ['page', 'frame', 'selection', 'link', 'image', 'video', 'audio', 'editable'];
// One storage.sync key per add-on, so two settings pages can't overwrite each
// other's choice.
const ADDON_KEYS = { cmdClick: 'addon:cmdClick', externalLinks: 'addon:externalLinks', renLinks: 'addon:renLinks' };
// Whether ⌘-click is actually on (setting and site access). Open pages follow
// this one value, so revoking access turns them off too.
const CMD_CLICK_ACTIVE_KEY = 'cmdClickActive';
const WEB_ORIGINS = ['http://*/*', 'https://*/*'];
const CMD_CLICK_SCRIPT_ID = 'cmd-click';
const FOCUS_KEY = 'chromeFocus';
const SESSION_START_KEY = 'sessionStartedAt';
// Tabs Chrome restores in the first seconds after it starts aren't links from
// other apps.
const STARTUP_GRACE_MS = 10_000;
// A tab that appears this soon after Chrome comes back from another app was
// opened by that app. (Measured on macOS: about 40 ms.)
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
    // From Chromarc's settings page (no url) or the ⌘-click add-on (a link's
    // url). Answers { opened } so the page can fall back to a normal tab.
    openFromRequest(message.url, sender)
      .then((opened) => sendResponse({ opened }))
      .catch((error) => {
        console.error('Chromarc: open Little Window failed', error);
        sendResponse({ opened: false });
      });
    return true;
  }
});

chrome.tabs.onCreated.addListener((tab) => {
  catchLinkFromOtherApp(tab).catch((error) => console.error('Chromarc: external link check failed', error));
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && Object.values(ADDON_KEYS).some((key) => changes[key])) syncAddons();
});
chrome.permissions.onAdded.addListener(() => syncAddons());
chrome.permissions.onRemoved.addListener(() => syncAddons());

chrome.windows.onRemoved.addListener((windowId) => {
  updateLittleWindowIds((ids) => ids.filter((id) => id !== windowId)).catch(console.error);
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  noteFocus(windowId);
  noteRenFocus(windowId);
  if (windowId !== chrome.windows.WINDOW_ID_NONE) refreshToMainMenu();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === REN_ALARM) syncRenBridge();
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
  if (typeof info.menuItemId === 'string' && info.menuItemId.startsWith(MENU_REOPEN_ITEM)) {
    const [hostIndex, profileId] = info.menuItemId.slice(MENU_REOPEN_ITEM.length).split(':');
    return reopenInProfile(tab, Number(hostIndex), profileId);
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
      contexts: PAGE_MENU_CONTEXTS,
      visible: false,
    });
    // Its items come from Ren (syncReopenMenu).
    chrome.contextMenus.create({
      id: MENU_REOPEN,
      title: 'Reopen in another Chrome profile',
      contexts: PAGE_MENU_CONTEXTS,
      visible: false,
    });
    syncReopenMenu();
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

// Opens `url` (or the start page) in a new Little Window, or moves an existing
// tab into one when given `{ tabId }`.
async function openLittleWindow(url = LITTLE_PAGE, { tabId, focused = true } = {}) {
  const win = await chrome.windows.create({
    ...(tabId === undefined ? { url } : { tabId }),
    type: 'popup',
    focused,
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

// Moves the page itself to your main window, so it keeps its scroll position,
// form input and history. If Chrome refuses the move, the address is reopened
// there instead.
// (The manifest keeps Chromarc out of Incognito, so every window here belongs
// to the regular profile.)
const promoting = new Set();

async function littleWindowToMain(tab) {
  if (!tab?.url || promoting.has(tab.windowId)) return false;
  // Claimed before the first await so a double press can't open two tabs.
  promoting.add(tab.windowId);
  try {
    if (!(await isLittleWindow(tab.windowId))) return false;
    if (tab.url.startsWith(LITTLE_PAGE)) {
      // Nothing loaded yet: open a new tab instead of moving the start page.
      await openInMainWindow(undefined, { active: true });
      await chrome.tabs.remove(tab.id).catch(() => {});
    } else if (!(await moveToMainWindow(tab))) {
      // Only when the move itself failed, so a loaded page is never requested twice.
      await openInMainWindow(tab.url, { active: true });
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
    // A moved tab leaves its Little Window empty, and Chrome closes it.
    return true;
  } finally {
    promoting.delete(tab.windowId);
  }
}

// Returns false only if the tab couldn't be moved. Once it has moved, a failure
// to focus it doesn't count: reopening then would load the page twice.
async function moveToMainWindow(tab) {
  let target;
  try {
    target = await findMainWindow();
    if (target) {
      await chrome.tabs.move(tab.id, { windowId: target.id, index: -1 });
    } else {
      await chrome.windows.create({ tabId: tab.id, type: 'normal', focused: true });
      return true;
    }
  } catch {
    return false;
  }
  await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
  await chrome.windows.update(target.id, { focused: true }).catch(() => {});
  return true;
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
// "Reopen in another Chrome profile" shows the same way, and only while Ren
// has listed profiles to reopen in.
let menuQueue = Promise.resolve();

const updateMenu = (id, properties) =>
  new Promise((resolve) => chrome.contextMenus.update(id, properties, () => resolve(void chrome.runtime.lastError)));

function refreshToMainMenu() {
  menuQueue = menuQueue
    .then(async () => {
      const focused = await chrome.windows.getLastFocused().catch(() => undefined);
      const visible = focused ? await isLittleWindow(focused.id) : false;
      await updateMenu(MENU_TO_MAIN, { visible });
      await updateMenu(MENU_REOPEN, { visible: visible && renReopenTarget() !== undefined });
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
// renLinks:      links Ren hands to this profile open in a Little Window (see
//                "Links from Ren" below; it needs no access to websites).

async function getAddons() {
  const stored = await chrome.storage.sync.get(Object.values(ADDON_KEYS));
  return {
    cmdClick: Boolean(stored[ADDON_KEYS.cmdClick]),
    externalLinks: Boolean(stored[ADDON_KEYS.externalLinks]),
    renLinks: Boolean(stored[ADDON_KEYS.renLinks]),
  };
}

function hasWebAccess() {
  return chrome.permissions.contains({ origins: WEB_ORIGINS });
}

// Brings everything in line with the settings and the permission: registers
// or removes the ⌘-click script, publishes whether it's active, and gives
// site access back once both add-ons are off (including when they were turned
// off on another computer). Runs one at a time.
let addonQueue = Promise.resolve();

function syncAddons() {
  addonQueue = addonQueue
    .then(async () => {
      const addons = await getAddons();
      if (!addons.cmdClick && !addons.externalLinks) await removeSiteAccess();
      const access = await hasWebAccess();
      const active = addons.cmdClick && access;
      await chrome.storage.local.set({ [CMD_CLICK_ACTIVE_KEY]: active });

      const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [CMD_CLICK_SCRIPT_ID] });
      if (active && registered.length === 0) {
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
      } else if (!active && registered.length > 0) {
        // Scripts already in open pages switch off through cmdClickActive.
        await chrome.scripting.unregisterContentScripts({ ids: [CMD_CLICK_SCRIPT_ID] });
      }

      if (!addons.renLinks) await removeNativeMessaging();
      await syncRenBridge();
    })
    .catch((error) => console.error('Chromarc: add-on sync failed', error));
  return addonQueue;
}

// Gives back every site Chromarc was granted, including single sites you
// allowed under "On specific sites", which checking for all-site access misses.
async function removeSiteAccess() {
  const required = new Set(chrome.runtime.getManifest().host_permissions ?? []);
  const { origins = [] } = await chrome.permissions.getAll();
  const optional = origins.filter((origin) => !required.has(origin));
  if (optional.length > 0) await chrome.permissions.remove({ origins: optional }).catch(console.error);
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

// The toolbar popup's button (no url, from an extension page) or a ⌘-clicked
// link (a url, from a web page). A ⌘-click inside a Little Window opens a
// background tab in your main window instead, as ⌘-click normally does.
async function openFromRequest(url, sender) {
  if (url === undefined) {
    // Only Chromarc's own pages (the popup, the setup tab, the options page)
    // open a blank Little Window.
    if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
    await openLittleWindow();
    return true;
  }
  if (!sender.tab || !isWebUrl(url)) return false;
  // Checked live, not from cmdClickActive, in case access was just turned off.
  // The page has already cancelled the click, so do what ⌘-click normally
  // does: open a background tab next to it.
  if (!(await getAddons()).cmdClick || !(await hasWebAccess())) {
    await chrome.tabs
      .create({ url, windowId: sender.tab.windowId, index: sender.tab.index + 1, openerTabId: sender.tab.id, active: false })
      // The page's tab may have moved to another window meanwhile.
      .catch(() => chrome.tabs.create({ url, active: false }));
    return true;
  }
  if (await isLittleWindow(sender.tab.windowId)) {
    await openInMainWindow(url, { active: false });
  } else {
    await openLittleWindow(url);
  }
  return true;
}

// Records focus changes, and separately when Chrome last came back from
// another app (`cameBackAt`). On macOS, switching between Chrome windows goes
// straight from one window to the next, while switching apps goes through
// WINDOW_ID_NONE. `cameBackAt` survives later switches between Chrome windows,
// because a link from another app can focus one window and then, a moment
// after its tab appears, another. With no earlier record (just after Chromarc
// is installed or reloaded), the first focus counts as coming back.
let focusQueue = Promise.resolve();

function noteFocus(windowId) {
  const at = Date.now();
  focusQueue = focusQueue
    .then(async () => {
      const NONE = chrome.windows.WINDOW_ID_NONE;
      const { [FOCUS_KEY]: previous } = await chrome.storage.session.get(FOCUS_KEY);
      const cameBack = windowId !== NONE && (!previous || previous.windowId === NONE);
      await chrome.storage.session.set({
        [FOCUS_KEY]: { windowId, at, cameBackAt: cameBack ? at : previous?.cameBackAt },
      });
    })
    .catch(console.error);
  return focusQueue;
}

// Reads the focus record in line with the updates already queued. Settles to
// null if the read fails, so neither the caller nor the queue is left waiting.
function snapshotFocus() {
  const snapshot = focusQueue
    .then(() => chrome.storage.session.get([FOCUS_KEY, SESSION_START_KEY]))
    .catch((error) => {
      console.error(error);
      return null;
    });
  focusQueue = snapshot;
  return snapshot;
}

// Chrome doesn't say where a new tab came from. A link clicked in another app
// shows up as a tab starting a fresh navigation (no address yet; a reopened
// tab already has one) while Chrome is in the background or within a moment
// of it coming back from another app. That tab is moved, not reloaded, into a
// Little Window, so a one-time link isn't used twice. Tabs Chrome restores at
// startup and tabs Chromarc opens itself are left alone.
async function catchLinkFromOtherApp(tab) {
  const createdAt = Date.now();
  // Taken in line with the focus updates already queued, before any await, so
  // later focus changes (an Alt-Tab, a window switch) can't change the answer.
  const snapshot = snapshotFocus();
  const url = tab.pendingUrl;
  // Links from other apps open as the active tab; background tabs that other
  // extensions create are left alone.
  if (!tab.active || tab.url || !isWebUrl(url) || ownTabUrls.has(url)) return false;
  if (!(await getAddons()).externalLinks || !(await hasWebAccess())) return false;

  const stored = await snapshot;
  if (!stored) return false;
  const sessionStart = stored[SESSION_START_KEY];
  if (!sessionStart || createdAt - sessionStart < STARTUP_GRACE_MS) return false;
  const focus = stored[FOCUS_KEY];
  const inBackground = focus?.windowId === chrome.windows.WINDOW_ID_NONE;
  // Any Chrome window counts: macOS may bring a Little Window to the front
  // while Chrome puts the new tab in your main window.
  const cameBackAt = focus?.cameBackAt;
  const justCameBack = cameBackAt !== undefined && cameBackAt <= createdAt && createdAt - cameBackAt <= REFOCUS_WINDOW_MS;
  if (!inBackground && !justCameBack) return false;

  const win = await chrome.windows.get(tab.windowId).catch(() => undefined);
  if (win?.type !== 'normal') return false;

  try {
    await openLittleWindow(undefined, { tabId: tab.id });
    return true;
  } catch {
    return false; // Leave the tab where it is.
  }
}

// ---------------------------------------------------------------------------
// Links from Ren (add-on, off by default)
//
// Ren's desktop app hands this Chrome profile a link before Chrome opens any
// tab, through Ren's native messaging host (docs/ren-bridge.md). Chromarc
// opens it straight into a Little Window, so it never shows in your main
// window first, and the focus-based guess above never sees it: that only
// looks at tabs in normal windows. Chromarc makes the connection; Ren can't
// reach a profile that hasn't turned the add-on on. It needs no access to
// websites, only Chrome's permission to talk to Ren's host.
//
// Each link carries an id. Chromarc records the id (never the address) for
// the rest of this browser session before opening it, so a link Ren sends
// again after a dropped connection is answered `duplicate`, not opened twice.

const REN_ALARM = 'ren-bridge';
const REN_STATUS_KEY = 'renBridgeStatus';
const REN_SEEN_KEY = 'renDeliveredIds';
const REN_PAUSED_KEY = 'renPausedUntil';
const REN_INSTANCE_KEY = 'renInstanceId';
const REN_PROOF_KEY = 'renBridgeProof';
// Quick retries after a host fails; after these, the alarm tries once a minute.
// A host that's running while Ren isn't keeps its connection open instead.
const REN_RETRY_MS = [1_000, 2_000, 5_000, 10_000, 20_000];
// After Ren says goodbye (a version mismatch), leave that host alone this long.
const REN_BYE_PAUSE_MS = 60 * 60_000;
const WORKER_STARTED_AT = Date.now();

// One entry per host: { port, retryTimer, retryIndex, said, features, profiles }.
// `features` are the optional parts Ren's welcome listed, and `profiles` the
// last list Ren sent; both are forgotten when Ren goes away.
const renLinks = new Map();
// Each host's state for the toolbar popup (summariseRenStates).
let renStates = {};
let renBridgeQueue = Promise.resolve();
// Messages to and from Ren are handled one at a time, in order, so two copies
// of one link can't both pass the duplicate check.
let renQueue = Promise.resolve();

function renLink(host) {
  if (!renLinks.has(host)) {
    renLinks.set(host, { port: undefined, retryTimer: undefined, retryIndex: 0, said: undefined, features: [], profiles: [] });
  }
  return renLinks.get(host);
}

function hasNativeMessaging() {
  return chrome.permissions.contains({ permissions: ['nativeMessaging'] });
}

// Gives the permission back once the add-on is off, unless the manifest
// requires it (the end-to-end tests' copy does).
async function removeNativeMessaging() {
  if (chrome.runtime.getManifest().permissions?.includes('nativeMessaging')) return;
  if (await hasNativeMessaging()) await chrome.permissions.remove({ permissions: ['nativeMessaging'] }).catch(console.error);
}

// Connects to each Ren host when the add-on is on and allowed, and
// disconnects otherwise. Runs one at a time.
function syncRenBridge() {
  renBridgeQueue = renBridgeQueue
    .then(async () => {
      const on = (await getAddons()).renLinks && (await hasNativeMessaging());
      if (on) {
        if (!(await chrome.alarms.get(REN_ALARM))) await chrome.alarms.create(REN_ALARM, { periodInMinutes: 1 });
        const { [REN_PAUSED_KEY]: paused = {} } = await chrome.storage.session.get(REN_PAUSED_KEY);
        for (const host of REN_HOSTS) {
          if ((paused[host] ?? 0) > Date.now()) await setRenState(host, 'version');
          else connectRen(host);
        }
      } else {
        await chrome.alarms.clear(REN_ALARM);
        for (const host of REN_HOSTS) disconnectRen(host);
        renStates = {};
        await chrome.storage.session.remove(REN_PAUSED_KEY);
        await publishRenStates();
      }
    })
    .catch((error) => console.error('Chromarc: Ren connection update failed', error));
  return renBridgeQueue;
}

function connectRen(host) {
  const link = renLink(host);
  clearTimeout(link.retryTimer);
  link.retryTimer = undefined;
  if (link.port || typeof chrome.runtime.connectNative !== 'function') return;
  let port;
  try {
    port = chrome.runtime.connectNative(host);
  } catch {
    setRenState(host, 'waiting');
    scheduleRenRetry(host);
    return;
  }
  link.port = port;
  link.said = undefined;
  // Until Ren says welcome, its host may be running without Ren.
  setRenState(host, 'waiting');
  port.onMessage.addListener((message) => receiveFromRen(host, port, message));
  port.onDisconnect.addListener(() => {
    // Read even when unused, so Chrome doesn't report it as unchecked.
    const reason = chrome.runtime.lastError?.message ?? '';
    if (link.port !== port) return;
    link.port = undefined;
    forgetRenSession(link);
    if (link.said === 'bye') return;
    // Not installed, or doesn't accept this copy of Chromarc: normal for a
    // Ren app you don't have. Only the minute alarm tries again.
    if (/not found|forbidden/i.test(reason)) {
      setRenState(host, 'unavailable');
      return;
    }
    setRenState(host, 'waiting');
    scheduleRenRetry(host);
  });
  renQueue = renQueue.then(() => sayHelloToRen(port)).catch(console.error);
}

function disconnectRen(host) {
  const link = renLink(host);
  clearTimeout(link.retryTimer);
  link.retryTimer = undefined;
  link.retryIndex = 0;
  const port = link.port;
  link.port = undefined;
  forgetRenSession(link);
  // Chrome doesn't fire onDisconnect for the side that disconnects.
  port?.disconnect();
}

// What Ren told this connection holds only while Ren is there.
function forgetRenSession(link) {
  const had = link.profiles.length > 0;
  link.features = [];
  link.profiles = [];
  if (had) syncReopenMenu();
}

function scheduleRenRetry(host) {
  const link = renLink(host);
  if (link.retryTimer !== undefined || link.retryIndex >= REN_RETRY_MS.length) return;
  const delay = REN_RETRY_MS[link.retryIndex++];
  link.retryTimer = setTimeout(() => {
    link.retryTimer = undefined;
    syncRenBridge();
  }, delay);
}

function setRenState(host, state) {
  renStates = { ...renStates, [host]: state };
  return publishRenStates();
}

function publishRenStates() {
  return chrome.storage.session.set({ [REN_STATUS_KEY]: summariseRenStates(renStates) }).catch(console.error);
}

// A random id for this profile's copy of Chromarc, so Ren can tell two
// profiles apart. It says nothing about you.
async function getRenInstanceId() {
  const { [REN_INSTANCE_KEY]: stored } = await chrome.storage.local.get(REN_INSTANCE_KEY);
  if (stored) return stored;
  const id = crypto.randomUUID();
  await chrome.storage.local.set({ [REN_INSTANCE_KEY]: id });
  return id;
}

async function sayHelloToRen(port) {
  postToRen(port, {
    type: 'hello',
    v: REN_PROTOCOL_VERSION,
    instanceId: await getRenInstanceId(),
    startedAt: WORKER_STARTED_AT,
    version: chrome.runtime.getManifest().version,
    features: REN_FEATURES,
  });
}

function postToRen(port, message) {
  try {
    port.postMessage(message);
  } catch {
    // The connection closed. Ren treats an unanswered link as uncertain and never sends it again.
  }
}

function receiveFromRen(host, port, message) {
  renQueue = renQueue
    .then(() => handleRenMessage(host, port, message))
    // Never the message itself: it can hold an address.
    .catch((error) => console.error('Chromarc: a message from Ren failed', error?.name));
  return renQueue;
}

async function handleRenMessage(host, port, raw) {
  const message = parseRenMessage(raw);
  const link = renLink(host);
  const live = link.port === port;
  const reply = (answer) => postToRen(port, answer);
  switch (message.type) {
    case 'welcome':
      if (!live) return;
      link.said = 'welcome';
      link.retryIndex = 0;
      forgetRenSession(link);
      link.features = message.features;
      await setRenState(host, 'connected');
      if (link.features.includes('active')) await tellRenIfFocused(port);
      return;
    case 'detached':
      if (!live) return;
      link.said = undefined;
      forgetRenSession(link);
      return setRenState(host, 'waiting');
    case 'bye': {
      if (!live) return;
      link.said = 'bye';
      forgetRenSession(link);
      const { [REN_PAUSED_KEY]: paused = {} } = await chrome.storage.session.get(REN_PAUSED_KEY);
      await chrome.storage.session.set({ [REN_PAUSED_KEY]: { ...paused, [host]: Date.now() + REN_BYE_PAUSE_MS } });
      return setRenState(host, message.reason === 'version' ? 'version' : 'unavailable');
    }
    case 'open':
      return deliverRenLink(message, reply);
    case 'refuse':
      return reply({ type: 'result', id: message.id, status: 'refused', reason: message.reason });
    case 'prove':
      await chrome.storage.local.set({ [REN_PROOF_KEY]: message.nonce });
      return reply({ type: 'proved', nonce: message.nonce });
    case 'ping':
      return reply({ type: 'pong', ref: message.ref });
    // The optional parts, only from a Ren that listed them in its welcome;
    // from any other Ren they're as unknown as they are in plain v1.
    case 'profiles':
      if (!live || link.said !== 'welcome' || !link.features.includes('profiles')) {
        return reply({ type: 'error', reason: 'unknown-type' });
      }
      link.profiles = message.profiles;
      return syncReopenMenu();
    case 'close':
      if (!live || link.said !== 'welcome' || !link.features.includes('close')) {
        return reply({ type: 'error', reason: 'unknown-type' });
      }
      return closeForRen(message.windowId, reply);
    default:
      return reply({ type: 'error', reason: message.reason });
  }
}

// Answers `received` once the link is recorded and about to open, then one
// `result`: opened, duplicate, refused or failed.
async function deliverRenLink({ id, url, focused }, reply) {
  if (!(await getAddons()).renLinks) return reply({ type: 'result', id, status: 'refused', reason: 'off' });
  let fresh;
  try {
    fresh = await markRenLinkDelivered(id);
  } catch {
    return reply({ type: 'result', id, status: 'failed', reason: 'storage' });
  }
  if (!fresh) return reply({ type: 'result', id, status: 'duplicate' });
  reply({ type: 'received', id });
  try {
    const win = await openLittleWindow(url, { focused });
    reply({ type: 'result', id, status: 'opened', windowId: win.id });
  } catch {
    reply({ type: 'result', id, status: 'failed', reason: 'window' });
  }
}

// False when the id was already delivered this browser session.
async function markRenLinkDelivered(id) {
  const { [REN_SEEN_KEY]: seen } = await chrome.storage.session.get(REN_SEEN_KEY);
  const next = rememberRenId(seen, id);
  if (!next) return false;
  await chrome.storage.session.set({ [REN_SEEN_KEY]: next });
  return true;
}

// ---------------------------------------------------------------------------
// Chrome profiles, through Ren (optional parts of v1; docs/ren-bridge.md, "Profiles")
//
// Chromarc can't see your other Chrome profiles; Ren can. So Ren sends each
// profile the list of the others, and a Little Window's right-click menu
// offers "Reopen in another Chrome profile" with one item each. Picking one
// sends Ren this page's address, then Ren explains that the page reloads and
// that sign-in and anything unsaved stay behind, opens it in that profile, and
// only then asks this profile to close the Little Window. If anything goes
// wrong, the Little Window stays. The address is sent only on that click.
//
// Ren also hears when a window in this profile takes focus (`active`, with no
// window or page), so it can send links to the profile you were last using.

// The connection whose profiles the menu shows: the first host, in
// REN_HOSTS order, where Ren is attached, can reopen, and listed some.
function renReopenTarget() {
  for (const [index, host] of REN_HOSTS.entries()) {
    const link = renLinks.get(host);
    if (link?.port && link.said === 'welcome' && link.features.includes('reopen') && link.profiles.length > 0) {
      return { index, host, link };
    }
  }
  return undefined;
}

// Menu titles: `&` would underline the next letter on Windows and Linux, and
// `%s` would be replaced with the selected text.
const menuTitle = (name) => name.replace(/&/g, '&&').replace(/%/g, '\uFF05');

// Rebuilds the profile items from what Ren sent. Removing the parent removes
// every item under it, including any left by a worker Chrome stopped.
function syncReopenMenu() {
  menuQueue = menuQueue
    .then(async () => {
      await new Promise((resolve) => chrome.contextMenus.remove(MENU_REOPEN, () => resolve(void chrome.runtime.lastError)));
      const create = (properties) =>
        new Promise((resolve) => chrome.contextMenus.create(properties, () => resolve(void chrome.runtime.lastError)));
      await create({ id: MENU_REOPEN, title: 'Reopen in another Chrome profile', contexts: PAGE_MENU_CONTEXTS, visible: false });
      const target = renReopenTarget();
      for (const profile of target?.link.profiles ?? []) {
        await create({
          id: `${MENU_REOPEN_ITEM}${target.index}:${profile.id}`,
          parentId: MENU_REOPEN,
          title: menuTitle(profile.name),
          contexts: PAGE_MENU_CONTEXTS,
        });
      }
    })
    .catch(console.error);
  refreshToMainMenu();
  return menuQueue;
}

// What the menu reads, for the end-to-end tests.
async function renReopenMenu() {
  await menuQueue;
  const target = renReopenTarget();
  return target ? target.link.profiles.map((profile) => ({ id: `${MENU_REOPEN_ITEM}${target.index}:${profile.id}`, title: menuTitle(profile.name) })) : [];
}

// Sends Ren a Little Window's page to reopen in `profileId`. Only from a
// Little Window showing a web page, and only to a Ren that listed that
// profile. Chromarc closes nothing here: Ren asks, once the page is open there.
async function reopenInProfile(tab, hostIndex, profileId) {
  const host = REN_HOSTS[hostIndex];
  const link = host === undefined ? undefined : renLinks.get(host);
  if (!link?.port || link.said !== 'welcome' || !link.features.includes('reopen')) return false;
  if (!link.profiles.some((profile) => profile.id === profileId)) return false;
  if (!tab?.url || !(await isLittleWindow(tab.windowId))) return false;
  const checked = checkRenUrl(tab.url);
  if (checked.reason) {
    // The start page, or an address Ren wouldn't take.
    await flashBadge(tab.id, '!', '#d93025');
    return false;
  }
  postToRen(link.port, { type: 'reopen', ref: crypto.randomUUID(), url: checked.url, profile: profileId, windowId: tab.windowId });
  return true;
}

// Closes a Little Window Ren reopened elsewhere. Only a Little Window: any
// other window id is refused, so Ren can never close your main window.
async function closeForRen(windowId, reply) {
  if (!(await isLittleWindow(windowId))) return reply({ type: 'closed', windowId, status: 'refused' });
  try {
    await chrome.windows.remove(windowId);
    reply({ type: 'closed', windowId, status: 'closed' });
  } catch {
    reply({ type: 'closed', windowId, status: 'failed' });
  }
}

// Whether a window in this profile had focus when Chrome last said. Each
// profile's Chromarc sees only its own windows, and WINDOW_ID_NONE when you
// go to another profile or app, so focus coming back from NONE means this
// profile is the one you're using now.
let renFocusInProfile;

function noteRenFocus(windowId) {
  const focused = windowId !== chrome.windows.WINDOW_ID_NONE;
  const cameIn = focused && renFocusInProfile !== true;
  renFocusInProfile = focused;
  if (cameIn) tellRenActive();
}

function tellRenActive() {
  for (const host of REN_HOSTS) {
    const link = renLinks.get(host);
    if (link?.port && link.said === 'welcome' && link.features.includes('active')) postToRen(link.port, { type: 'active' });
  }
}

// On welcome: tells Ren if a window in this profile has focus right now.
async function tellRenIfFocused(port) {
  const focused = await chrome.windows.getLastFocused().catch(() => undefined);
  if (focused?.focused) {
    renFocusInProfile = true;
    postToRen(port, { type: 'active' });
  }
}

// Chrome stops an idle worker and starts it again for the next event, so each
// start reconnects to Ren if the add-on is on. Last, so every constant above exists.
syncRenBridge();
