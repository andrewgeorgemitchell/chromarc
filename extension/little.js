import { resolveInput } from './url.js';

const form = document.getElementById('go');
const input = document.getElementById('query');
const error = document.getElementById('error');

input.addEventListener('input', () => {
  error.hidden = true;
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const target = resolveInput(input.value);
  if (!target) return;
  if (target.kind === 'unsupported') {
    error.textContent = 'Little Windows only open web addresses (http and https).';
    error.hidden = false;
  } else if (target.kind === 'url') {
    location.assign(target.url);
  } else {
    const tab = await chrome.tabs.getCurrent();
    // Uses whichever search engine you've set in Chrome.
    await chrome.search.query({ text: target.text, tabId: tab.id });
  }
});

// Lets the end-to-end test know the handlers above are attached.
document.documentElement.dataset.ready = '';

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.close();
});

chrome.commands.getAll().then((commands) => {
  const toMain = commands.find((command) => command.name === 'little-window-to-main');
  const hint = document.getElementById('to-main-hint');
  if (toMain?.shortcut) {
    const key = document.createElement('kbd');
    key.textContent = toMain.shortcut;
    hint.append(key, ' moves a page to your main window');
  } else {
    hint.textContent = 'right-click › Open in main window';
  }
});
