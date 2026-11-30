'use strict';

// Chromarc service worker. Classic (non-module) script on purpose: top-level
// functions are globals, which lets the end-to-end tests call them directly.

const LITTLE_PAGE = chrome.runtime.getURL('little.html');
const OFFSCREEN_PAGE = 'offscreen.html';
const LITTLE_WINDOWS_KEY = 'littleWindowIds';
const MENU_OPEN_LINK = 'open-link-in-little-window';
const MENU_TO_MAIN = 'little-window-to-main';
const TOAST_HOST_ID = 'chromarc-toast';

// ---------------------------------------------------------------------------
// Wiring

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  createMenus();
  if (reason === chrome.runtime.OnInstalledReason.INSTALL && (await missingShortcuts()).length > 0) {
    await chrome.tabs.create({ url: chrome.runtime.getURL('setup.html') });
  }
});

chrome.runtime.onStartup.addListener(createMenus);

chrome.commands.onCommand.addListener((command, tab) => {
  handleCommand(command, tab).catch((error) => console.error(`Chromarc: ${command} failed`, error));
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  handleMenuClick(info, tab).catch((error) => console.error('Chromarc: menu action failed', error));
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.target !== 'background') return;
  if (message.type === 'open-little-window') {
    openLittleWindow().catch((error) => console.error('Chromarc: open Little Window failed', error));
    sendResponse({ ok: true });
  }
});

chrome.windows.onRemoved.addListener((windowId) => {
  updateLittleWindowIds((ids) => ids.filter((id) => id !== windowId)).catch(console.error);
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) refreshToMainMenu(windowId).catch(console.error);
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
    await chrome.scripting.executeScript({ target: { tabId }, func: renderToast, args: [TOAST_HOST_ID, message] });
    return true;
  } catch {
    // chrome:// pages, the Web Store and other extensions' pages can't be scripted.
    return false;
  }
}

// Runs inside the page. Uses only CSSOM styles and a closed shadow root so the
// page's CSS and Content Security Policy can't break or block it.
function renderToast(hostId, message) {
  document.getElementById(hostId)?.remove();

  const host = document.createElement('div');
  host.id = hostId;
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
  setTimeout(() => {
    if (!animate) return host.remove();
    const fade = toast.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'forwards' });
    fade.onfinish = () => host.remove();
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
  await refreshToMainMenu(win.id);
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

// Chrome won't move a tab out of a popup window, so this reopens the page in
// your main window and closes the Little Window. Page state such as scroll
// position or a half-filled form doesn't come along.
async function littleWindowToMain(tab) {
  if (!tab?.url || !(await isLittleWindow(tab.windowId))) return false;

  const url = tab.url.startsWith(LITTLE_PAGE) ? undefined : tab.url;
  const target = await findMainWindow(tab.incognito);
  if (target) {
    await chrome.tabs.create({ windowId: target.id, url, active: true });
    await chrome.windows.update(target.id, { focused: true });
  } else {
    await chrome.windows.create({ url, type: 'normal', focused: true, incognito: tab.incognito });
  }
  await chrome.windows.remove(tab.windowId);
  return true;
}

async function findMainWindow(incognito) {
  try {
    const last = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    if (last.incognito === incognito) return last;
  } catch {
    // No normal window has been focused yet.
  }
  const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
  return windows.find((win) => win.incognito === incognito);
}

// "Open in main window" only shows in the right-click menu of Little Windows.
async function refreshToMainMenu(windowId) {
  const visible = await isLittleWindow(windowId);
  chrome.contextMenus.update(MENU_TO_MAIN, { visible }, () => void chrome.runtime.lastError);
}
