'use strict';

// Offscreen documents can't use navigator.clipboard (they never have focus),
// so this uses the textarea + execCommand('copy') route Chrome documents for
// the CLIPBOARD offscreen reason.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.target !== 'offscreen' || message.type !== 'copy') return;
  const textarea = document.getElementById('text');
  textarea.value = String(message.text);
  textarea.select();
  const ok = document.execCommand('copy');
  textarea.value = '';
  sendResponse({ ok });
});
