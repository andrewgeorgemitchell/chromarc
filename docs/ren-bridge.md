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
| `{ type: 'hello', v: 1, instanceId, startedAt, version, features }` | First, on every connection. `instanceId` is a random UUID kept in this profile's `chrome.storage.local`; `startedAt` is when this worker started (ms); `version` is Chromarc's; `features` lists the [optional parts](#profiles) it knows. |
| `{ type: 'received', id }` | The link is recorded and about to open. |
| `{ type: 'result', id, status, windowId?, reason? }` | One per `open`. `status` is `opened` (with the Little Window's `windowId`), `duplicate`, `refused` (with `reason`) or `failed` (with `reason`). |
| `{ type: 'proved', nonce }` | After a `prove`. |
| `{ type: 'pong', ref }` | After a `ping`. |
| `{ type: 'active' }` | A window in this profile took focus ([optional](#profiles)). |
| `{ type: 'reopen', ref, url, profile, windowId }` | You picked a profile under **Reopen in another Chrome profile** in a Little Window ([optional](#profiles)). |
| `{ type: 'closed', windowId, status }` | After a `close` ([optional](#profiles)): `closed`, `refused` (not a Little Window) or `failed`. |
| `{ type: 'error', reason }` | A message Chromarc can't use and can't tie to a link: `malformed`, `unknown-type`, `id` (an `open` with no id to echo), `nonce`, `ref`, `profiles`, `window`. |

### Ren to Chromarc

| Message | What Chromarc does |
| --- | --- |
| `{ type: 'welcome', v: 1, features? }` | Ren is attached. Chromarc shows it as connected. `features` lists the [optional parts](#profiles) Ren knows. |
| `{ type: 'detached' }` | Sent by the host when Ren goes away. Chromarc shows "Waiting for Ren to open". |
| `{ type: 'bye', reason }` | Ren won't talk to this Chromarc (`reason: 'version'` for an unsupported `v`), and the host closes the connection. Chromarc shows the version mismatch and stays off that host for an hour. |
| `{ type: 'open', id, url, focused? }` | Opens `url` in a new Little Window with `openLittleWindow(url)`. `focused` defaults to `true`. |
| `{ type: 'prove', nonce }` | Writes `{ renBridgeProof: nonce }` to `chrome.storage.local`, then answers `proved`. Ren finds the profile folder holding that nonce (`<profile>/Local Extension Settings/<id>/`), which tells it which profile this connection belongs to. |
| `{ type: 'ping', ref }` | Answers `pong`. |
| `{ type: 'profiles', profiles: [{ id, name }] }` | The other profiles this profile's Little Windows can reopen in, replacing the last list ([optional](#profiles)). |
| `{ type: 'close', windowId }` | Closes that Little Window, after Ren reopened its page elsewhere ([optional](#profiles)). |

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

## Profiles

Optional parts of v1, for choosing and switching profiles. Each side lists the parts it knows: Chromarc in its
`hello`'s `features`, Ren in its `welcome`'s. A side sends a part's messages only when the other side listed
it too. Chromarc answers a well-formed `profiles` or `close` from a Ren that didn't list them with
`{ type: 'error', reason: 'unknown-type' }`, as plain v1 does; a malformed one gets the reason `profiles` or `window`
instead. A Ren that lists nothing sees plain v1.

| Part | What it does |
| --- | --- |
| `profiles` | Ren sends each profile the others it can reopen in. |
| `active` | Chromarc tells Ren when a window in this profile takes focus. |
| `reopen` | A Little Window's right-click menu offers **Reopen in another Chrome profile**. |
| `close` | Ren closes the original Little Window once the page is open in the other profile. |

**The menu.** While a Little Window has focus and Ren has sent profiles to a host that lists `reopen`, its
right-click menu shows **Reopen in another Chrome profile**, with one item per profile, in Ren's order. Only the
first host (Ren QA's, then the stable app's) that qualifies fills it. Each list replaces the last. It's forgotten
when Ren goes away (`detached`, `bye`, or the connection dropping). `profiles` holds at most 16 entries, each with an
`id` matching `/^[A-Za-z0-9_-]{1,64}$/`, unique, and a `name`. Control characters in a name become spaces, and it's
cut to 80 characters. One bad entry refuses the whole list (`error`, `profiles`), and the last good list stays.

**Reopening.** Picking a profile sends Ren `{ type: 'reopen', ref, url, profile, windowId }`: a random `ref`
(a UUID), the Little Window's current address, the profile's id from Ren's list, and the Little Window's id.
Chromarc sends it only from a Little Window showing an `http:` or `https:` page (not its start page) within the
16384-character cap, and only for a profile in the current list. It loads nothing and closes nothing. Ren then
explains that the page loads again in the other profile and that sign-in and anything unsaved stay behind, and asks
first. Once that profile answers `opened`, Ren sends this profile `close` for the original. If you cancel, or the
other profile doesn't open it, the original stays.

**Closing.** `close` closes the window only if it's a Little Window, and answers `closed`. Any other window id is
`refused`, so Ren can never close a main window. `windowId` must be a non-negative integer (`error`, `window`).

**Last active profile.** Each profile's Chromarc sees only its own windows. Focus moving to another profile or
another app looks like "no window" to it. So when focus comes into one of its windows from no window, it sends
`{ type: 'active' }`, with no window or page, to each Ren that listed `active`. When Ren says welcome, it also
sends one if a window in this profile has focus right then. Ren uses the newest `active` to pick the profile you
were last using. Nothing is sent when focus leaves, or moves between windows of one profile.

## What stays the same

- Delivered links open with the same `openLittleWindow` as every other Little Window. **Open in main window**
  and ⌥⇧O move the live tab into this profile's main window, keeping its scroll position and form input, the same
  as for any Little Window. Closing the window leaves no tab behind.
- A delivered link's tab is in a popup window, and the links-from-other-apps add-on only looks at tabs in normal
  windows, so it never moves or reloads one.
- Ordinary browsing is unchanged. Links you click inside Chrome, and links other apps hand to Chrome directly,
  go where they always went.

## Privacy

Chromarc sends Ren only the messages above: no history or cookies, and nothing about which pages are open. It
sends a page's address only when you pick a profile under **Reopen in another Chrome profile**, and only that
Little Window's. When a window in this profile takes focus, it says only that. It never stores a link's address. Errors are logged without the message that caused them.

## Testing

- `pnpm test` checks the message rules (`tests/unit/ren-bridge.test.mjs`) and the pinned id.
- `node tests/e2e-ren.mjs` (part of `pnpm test:e2e`) starts headless Chrome with a test copy of Chromarc whose
  host names are `com.amwebdev.ren.chromarc.e2e` and an uninstalled `…e2e.missing`, so it can never reach a real
  Ren. It registers `tests/fixtures/ren-host.mjs` as that host: in the test profile's folder on macOS and Linux,
  and under `HKCU\Software\…\NativeMessagingHosts` on Windows, removed afterwards. That host behaves like Ren's.
  A stand-in Ren then checks each case above with synthetic pages on 127.0.0.1: no main-window tab, duplicates,
  a one-use link, promotion with typed text and scroll position, Ren quitting and the host crashing mid-delivery,
  Ren closed and reopened, `bye`, and the add-on turned off.
