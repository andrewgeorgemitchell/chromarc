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

// Add-ons. The setting is saved before Chrome's permission prompt opens,
// because the prompt can close this popup. The background worker turns the
// add-on on once both the setting and the permission are there.
const WEB_ORIGINS = ['http://*/*', 'https://*/*'];
const ADDONS = ['cmdClick', 'externalLinks'];
let addons = {};

async function renderAddons() {
  ({ addons = {} } = await chrome.storage.sync.get('addons'));
  for (const name of ADDONS) document.getElementById(`addon-${name}`).checked = Boolean(addons[name]);
  const anyOn = ADDONS.some((name) => addons[name]);
  const granted = await chrome.permissions.contains({ origins: WEB_ORIGINS });
  document.getElementById('needs-access').hidden = !anyOn || granted;
}

for (const name of ADDONS) {
  document.getElementById(`addon-${name}`).addEventListener('change', async (event) => {
    addons = { ...addons, [name]: event.target.checked };
    const saved = chrome.storage.sync.set({ addons });
    if (event.target.checked) {
      // Called straight from the click, as Chrome requires for permission prompts.
      await Promise.all([saved, chrome.permissions.request({ origins: WEB_ORIGINS }).catch(() => false)]);
    } else {
      await saved;
      if (!ADDONS.some((addon) => addons[addon])) {
        await chrome.permissions.remove({ origins: WEB_ORIGINS }).catch(() => false);
      }
    }
    renderAddons();
  });
}

document.getElementById('grant').addEventListener('click', async () => {
  await chrome.permissions.request({ origins: WEB_ORIGINS }).catch(() => false);
  renderAddons();
});

render();
renderAddons();
