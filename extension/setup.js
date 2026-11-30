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
}

render();
