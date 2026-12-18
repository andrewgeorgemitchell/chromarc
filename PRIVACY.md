# Chromarc privacy policy

Last updated: December 18, 2026 (v0.4.0)

Chromarc's developer doesn't collect, receive, store or sell any data about you or your browsing. Chromarc has
no servers, analytics or tracking, and makes no network requests of its own.

What Chromarc handles:

- **The current page's address.** When you press the copy shortcut, Chrome gives Chromarc temporary access to the
  tab you're on (the `activeTab` permission). Chromarc reads the page's address, writes it to your clipboard and
  shows a short "Copied" message on the page. It keeps no copy.
- **Links you open in a Little Window.** Chromarc opens the link in a small Chrome window. It remembers the ids of
  the Little Windows it opened until you close Chrome, so it knows which windows they are. It doesn't record
  their addresses.
- **What you type in a Little Window.** A web address (http or https) opens in that window. Anything written
  with `://` but another scheme (such as `ftp://`), and a short list of other schemes such as `file:`,
  `javascript:` and `mailto:`, is refused and goes nowhere, as is an `http:` or `https:` address that isn't
  valid. Everything else is a search:
  Chrome sends it to the search engine you've chosen in Chrome's settings, the same as typing it in Chrome's
  address bar, and that search engine's own privacy policy applies. Chromarc doesn't keep a copy.

- **Optional add-ons.** If you turn on an add-on, Chrome grants Chromarc access to websites. The ⌘-click add-on
  runs a script on web pages that only reacts to ⌘-clicks (Ctrl-clicks) on links and passes that link's address
  to Chromarc to open in a Little Window. The links-from-other-apps add-on looks at the address of each new tab
  to decide whether to move it to a Little Window. Chromarc stores your add-on choices with Chrome's synced
  settings (`chrome.storage.sync`).
- **Links from Ren (optional add-on).** If you turn it on, Chromarc connects to the Ren desktop app on your
  computer through Chrome's native messaging, and opens the web links Ren sends in a Little Window. For the rest
  of the browser session it keeps the ids of the links it opened (not their addresses), so a link is never
  opened twice. It keeps a random id for this profile so Ren can tell your Chrome profiles apart. It sends Ren
  nothing about your history or cookies: whether each link opened, and, with a Ren that supports profiles, that a
  window in this profile took focus (no window or page). When you pick **Reopen in another Chrome profile** in a
  Little Window, it sends Ren that Little Window's address, so Ren can open it in the profile you picked. Ren
  sends the names of your other Chrome profiles for that menu, and Chromarc keeps them only while Ren is
  connected. Nothing leaves your computer.
- **Window focus timing.** Chromarc keeps the time Chrome's windows last gained or lost focus, for the current
  browser session only (`chrome.storage.session`, cleared when Chrome quits). It does this whether or not the
  add-ons are on, and it never leaves your computer.
  It keeps no record of the pages or links.

With the add-ons off, Chromarc can't read your pages, history or other tabs in the background.

Questions: open an issue at https://github.com/andrewgeorgemitchell/chromarc/issues.
