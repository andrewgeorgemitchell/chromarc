# Links from Ren

The **Links from Ren** add-on lets [Ren](https://github.com/andrewgeorgemitchell/ren)'s desktop app hand a link to
one Chrome profile before Chrome opens any tab. Chromarc opens it straight into a Little Window, so the link never
flashes up in your main window first, and the focus-based guess the links-from-other-apps add-on makes never sees
it. Ren does the routing: which links come here, and which profile they go to. Chromarc only opens what Ren sends.

The add-on is off by default. When it's off, or Ren isn't installed, Chromarc works as it always has.

This is protocol v1, agreed with Ren's side (Ren issues I-2489 for Ren's host and I-2490 for this extension).
Ren's design doc holds the same contract.

## How the two connect

Each Ren app installs a [native messaging host](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
inside the app:

| Host | App |
| --- | --- |
| `com.amwebdev.ren.desktop.qa.chromarc` | Ren QA |
| `com.amwebdev.ren.desktop.chromarc` | Ren (reserved for the stable app) |

When you turn the add-on on in a profile, Chrome asks to let Chromarc "communicate with cooperating native
applications" (the optional `nativeMessaging` permission). Chromarc then calls `chrome.runtime.connectNative` for
each host, each on its own connection. "Not found" for one is normal: you may have only one of the apps. Chrome
starts the host and keeps the connection open, which also keeps Chromarc's service worker running.

Chromarc always starts the connection. Ren can't reach a profile that hasn't turned the add-on on. Each profile
has its own copy of Chromarc, its own connections and its own `instanceId`.

**A host that's running while Ren isn't** keeps the connection open and waits for Ren. It tells Chromarc
`detached` when Ren goes away, and replays Chromarc's `hello` to Ren when Ren comes back. So "connected, but no
`welcome` yet" means Ren is closed. Chromarc shows "Waiting for Ren to open" and doesn't reconnect.

**A host that fails** (the connection drops) gets retried after 1, 2, 5, 10 and 20 seconds, then once a minute
(a `chrome.alarms` alarm, which also wakes the worker after Chrome stops it). A host Chrome reports as missing or
forbidden is only retried by the minute alarm. After a `bye`, Chromarc leaves that host alone for an hour, or
until you turn the add-on off and on. Turning the add-on off disconnects, clears the alarm and gives the
permission back.

## Chromarc's id

A host's manifest names the one extension id it accepts (`allowed_origins`), and Chrome enforces it: that is how
Ren knows it's talking to Chromarc. So Chromarc's manifest carries a public `key`, which gives every unpacked copy
the same id, `ggohiddjefdkdnidjidppfmignmgkglc`, wherever it's loaded from. Only the public key is in the
repository. Nothing needs the private key: Chrome loads an unpacked extension from its public key alone.

The Chrome Web Store refuses a manifest with a `key` and assigns its own id, so `pnpm zip` leaves the key out. A
Web Store copy would have a different id, and Ren's host would need to list it too.

## Messages

Each message is one JSON object. Chrome frames them on the host's stdio.

### Chromarc to Ren

| Message | When |
| --- | --- |
| `{ type: 'hello', v: 1, instanceId, startedAt, version }` | First, on every connection. `instanceId` is a random UUID kept in this profile's `chrome.storage.local`; `startedAt` is when this worker started (ms); `version` is Chromarc's. |
| `{ type: 'received', id }` | The link is recorded and about to open. |
| `{ type: 'result', id, status, windowId?, reason? }` | One per `open`. `status` is `opened` (with the Little Window's `windowId`), `duplicate`, `refused` (with `reason`) or `failed` (with `reason`). |
| `{ type: 'proved', nonce }` | After a `prove`. |
| `{ type: 'pong', ref }` | After a `ping`. |
| `{ type: 'error', reason }` | A message Chromarc can't use and can't tie to a link: `malformed`, `unknown-type`, `id` (an `open` with no id to echo), `nonce`, `ref`. |

### Ren to Chromarc

| Message | What Chromarc does |
| --- | --- |
| `{ type: 'welcome', v: 1 }` | Ren is attached. Chromarc shows it as connected. |
| `{ type: 'detached' }` | Sent by the host when Ren goes away. Chromarc shows "Waiting for Ren to open". |
| `{ type: 'bye', reason }` | Ren won't talk to this Chromarc (`reason: 'version'` for an unsupported `v`), and the host closes the connection. Chromarc shows the version mismatch and stays off that host for an hour. |
| `{ type: 'open', id, url, focused? }` | Opens `url` in a new Little Window with `openLittleWindow(url)`. `focused` defaults to `true`. |
| `{ type: 'prove', nonce }` | Writes `{ renBridgeProof: nonce }` to `chrome.storage.local`, then answers `proved`. Ren finds the profile folder holding that nonce (`<profile>/Local Extension Settings/<id>/`), which tells it which profile this connection belongs to. |
| `{ type: 'ping', ref }` | Answers `pong`. |

Rules for `open`, each answered `{ type: 'result', id, status: 'refused', reason }` and opening nothing:

- `id` must match `/^[A-Za-z0-9_-]{8,64}$/`, else `reason: 'id'`.
- `url` must be an `http:` or `https:` address, else `reason: 'scheme'`: `javascript:`, `file:`, `data:`, `chrome:`,
  extension pages and anything that isn't an address are all refused.
- `url` is at most 16384 characters, else `reason: 'length'`. Ren checks the same cap before sending.
- The add-on must be on, else `reason: 'off'`.

`prove`'s nonce must match `/^ren-proof-[0-9a-f-]{36}$/`, and `ping`'s `ref` `/^[A-Za-z0-9_-]{1,64}$/`.

## Never opened twice

Before it opens a link, Chromarc records its `id` in `chrome.storage.session`: the last 500 ids, never the
addresses. The list survives the worker restarting and is cleared when Chrome quits. An `open` whose id is
already there gets `duplicate` and loads nothing, so a link can't load twice. That matters for one-time sign-in
links. Messages are handled one at a time, in order, so two copies of one `open` can't both pass the check.

What Ren can conclude from the answers:

- **`result` with `opened`:** the Little Window exists.
- **`received` but no `result`** (the connection dropped, or no result within 10 s): the link was recorded and may
  have opened. Ren treats the click as uncertain, never sends that id again, and offers the person explicit
  recovery: open in a normal Chrome window, Copy Link, or Cancel.
- **No `received` within 3 s:** Ren treats it as uncertain too.
- **`failed`:** Chrome refused to make the window (`reason: 'window'`), or Chromarc couldn't record the id
  (`reason: 'storage'`). Nothing opened.

## What stays the same

- Delivered links open with the same `openLittleWindow` as every other Little Window. **Open in main window**
  and ⌥⇧O move the live tab into this profile's main window, keeping its scroll position and form input, the same
  as for any Little Window. Closing the window leaves no tab behind.
- A delivered link's tab is in a popup window, and the links-from-other-apps add-on only looks at tabs in normal
  windows, so it never moves or reloads one.
- Ordinary browsing is unchanged. Links you click inside Chrome, and links other apps hand to Chrome directly,
  go where they always went.

## Privacy

Chromarc sends Ren only the messages above: no page addresses, history or cookies, and nothing about which pages
are open. It never stores a link's address. Errors are logged without the message that caused them.

## Testing

- `pnpm test` checks the message rules (`tests/unit/ren-bridge.test.mjs`) and the pinned id.
- `node tests/e2e-ren.mjs` (part of `pnpm test:e2e`) starts headless Chrome with a test copy of Chromarc whose
  host names are `com.amwebdev.ren.chromarc.e2e` and an uninstalled `…e2e.missing`, so it can never reach a real
  Ren. It registers `tests/fixtures/ren-host.mjs` as that host: in the test profile's folder on macOS and Linux,
  and under `HKCU\Software\…\NativeMessagingHosts` on Windows, removed afterwards. That host behaves like Ren's.
  A stand-in Ren then checks each case above with synthetic pages on 127.0.0.1: no main-window tab, duplicates,
  a one-use link, promotion with typed text and scroll position, Ren quitting and the host crashing mid-delivery,
  Ren closed and reopened, `bye`, and the add-on turned off.
