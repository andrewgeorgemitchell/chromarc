'use strict';

// Used both as the toolbar popup and as the tab opened on install when a
// shortcut couldn't be assigned.

async function render() {
  const commands = (await chrome.commands.getAll()).filter((command) => command.name !== '_execute_action');
  const list = document.getElementById('shortcuts');
  list.replaceChildren(
    ...commands.map((command) => {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = command.description;
      const key = document.createElement(command.shortcut ? 'kbd' : 'span');
      key.textContent = command.shortcut || 'Not set';
      if (!command.shortcut) key.className = 'unset';
      item.append(name, key);
      return item;
    }),
  );
  document.getElementById('missing').hidden = commands.every((command) => command.shortcut);
}

document.getElementById('edit').addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

// The toolbar popup closes by itself once the new window takes focus.
document.getElementById('little').addEventListener('click', () => {
  chrome.runtime.sendMessage({ target: 'background', type: 'open-little-window' });
});

// Refresh when you come back from the shortcuts page.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') render();
});

const isMac = /mac/i.test(navigator.userAgentData?.platform ?? navigator.platform);
if (!isMac) {
  for (const key of document.querySelectorAll('.copy-key')) key.textContent = 'Ctrl+Shift+C';
  for (const key of document.querySelectorAll('.click-key')) key.textContent = 'Ctrl';
}

// Add-ons. Each one is its own storage.sync key, saved before Chrome's
// permission prompt opens because the prompt can close this popup. The
// background worker turns an add-on on once the setting and its permission
// are both there, and gives the permission back when it's no longer needed.
const WEB_ACCESS = { origins: ['http://*/*', 'https://*/*'] };
const REN_ACCESS = { permissions: ['nativeMessaging'] };
const ADDONS = { cmdClick: WEB_ACCESS, externalLinks: WEB_ACCESS, renLinks: REN_ACCESS };
const key = (name) => `addon:${name}`;
const REN_STATUS = {
  connected: 'Connected to Ren.',
  waiting: 'Waiting for Ren to open.',
  version: "This Chromarc and your Ren don't match. Update the older one.",
  unavailable: "Ren isn't installed, or isn't set up to send links to Chromarc yet.",
};

async function renderAddons() {
  const names = Object.keys(ADDONS);
  const stored = await chrome.storage.sync.get(names.map(key));
  for (const name of names) document.getElementById(`addon-${name}`).checked = Boolean(stored[key(name)]);
  const webOn = stored[key('cmdClick')] || stored[key('externalLinks')];
  document.getElementById('needs-access').hidden = !webOn || (await chrome.permissions.contains(WEB_ACCESS));
  const renOn = Boolean(stored[key('renLinks')]);
  const renAllowed = await chrome.permissions.contains(REN_ACCESS);
  document.getElementById('needs-ren').hidden = !renOn || renAllowed;
  const { renBridgeStatus } = await chrome.storage.session.get('renBridgeStatus').catch(() => ({}));
  document.getElementById('ren-status').textContent = renOn && renAllowed ? REN_STATUS[renBridgeStatus] ?? '' : '';
}

for (const [name, access] of Object.entries(ADDONS)) {
  document.getElementById(`addon-${name}`).addEventListener('change', async (event) => {
    const saved = chrome.storage.sync.set({ [key(name)]: event.target.checked });
    // Requested straight from the click, as Chrome requires for permission prompts.
    const granted = event.target.checked ? chrome.permissions.request(access).catch(() => false) : null;
    await Promise.all([saved, granted]);
    renderAddons();
  });
}

document.getElementById('grant').addEventListener('click', async () => {
  await chrome.permissions.request(WEB_ACCESS).catch(() => false);
  renderAddons();
});

document.getElementById('grant-ren').addEventListener('click', async () => {
  await chrome.permissions.request(REN_ACCESS).catch(() => false);
  renderAddons();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && Object.keys(ADDONS).some((name) => changes[key(name)])) renderAddons();
  if (area === 'session' && changes.renBridgeStatus) renderAddons();
});
chrome.permissions.onAdded.addListener(renderAddons);
chrome.permissions.onRemoved.addListener(renderAddons);

render();
renderAddons();
