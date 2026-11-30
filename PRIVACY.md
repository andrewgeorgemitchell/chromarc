# Chromarc privacy policy

Last updated: November 30, 2026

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

Chromarc can't read your pages, history or other tabs in the background.

Questions: open an issue at https://github.com/andrewgeorgemitchell/chromarc/issues.
