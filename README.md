# Chromarc

<img src="extension/icons/icon-128.png" alt="" width="64" align="right" />

Chromarc is a Chrome extension that brings [Arc](https://arc.net)'s quick ways of handling links to Chrome:

- **Copy URL.** Press ⌘⇧C (Ctrl+Shift+C on Windows and Linux) to copy the current page's address. A small
  "Copied URL to clipboard" toast confirms it.
- **Little Window.** A small window with no tabs or toolbar for a quick search or a link you don't want
  cluttering your tabs. Press ⌥⇧N (Alt+Shift+N) to open one, or right-click a link and choose **Open link in
  Little Window**. If you want to keep the page, press ⌥⇧O (Alt+Shift+O) or right-click and choose **Open in
  main window**. The page moves as it is, keeping its scroll position and anything you typed. (If Chrome refuses the move,
  Chromarc opens the address in your main window instead, and that state is lost.)

Three optional add-ons, off until you turn them on in the toolbar popup:

- **⌘-click opens links in a Little Window** (Ctrl-click on Windows and Linux). ⌘⇧-click and middle-click still
  open a normal tab.
- **Links from other apps open in a Little Window**, like a PR link you click in Slack.
- **Links from Ren open in a Little Window.** [Ren](https://github.com/andrewgeorgemitchell/ren)'s desktop app sends
  links straight to the Chrome profile you choose, before Chrome opens a tab, so nothing shows in your main window
  first. Ren decides which links come here. With a Ren that supports it, a Little Window's right-click menu
  offers **Reopen in another Chrome profile**. See [Links from Ren](docs/ren-bridge.md).

It has no tracking or analytics and makes no network requests of its own. Searches you type in a Little Window
go to the search engine you've chosen in Chrome. See the [privacy policy](PRIVACY.md).

## Install

Chromarc isn't on the Chrome Web Store yet. To install it from source:

1. Download this repository (or `git clone` it).
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension` folder.

**Upgrading from 0.2 or earlier:** version 0.3 gives Chromarc a fixed id (for [Links from Ren](docs/ren-bridge.md)),
so Chrome treats it as a new extension. Remove the old Chromarc from `chrome://extensions`, load the folder again,
and set your shortcuts and add-ons again.

### Set ⌘⇧C yourself

Chrome won't give an extension a shortcut that Chrome already uses, and it uses ⌘⇧C for the DevTools element
picker. So Chromarc's copy shortcut starts out unset, and a setup page opens when you install it. To set it:

1. Open `chrome://extensions/shortcuts`.
2. Find **Copy the current page's URL** under Chromarc, click the pencil and press ⌘⇧C.

After that, ⌘⇧C copies the URL instead of opening the element picker. You can still open the picker with ⌘⌥C.
Click the Chromarc icon in the toolbar any time to see which shortcuts are set.

## Shortcuts

| Action                       | macOS | Windows / Linux | Arc    |
| ---------------------------- | ----- | --------------- | ------ |
| Copy the current page's URL  | ⌘⇧C\* | Ctrl+Shift+C\*  | ⌘⇧C    |
| Open a Little Window         | ⌥⇧N   | Alt+Shift+N     | ⌘⌥N    |
| Move a Little Window's page to your main window | ⌥⇧O | Alt+Shift+O | ⌘O |

\* You have to set this one yourself (see above).

Chrome doesn't let extensions use ⌘⌥ (Command+Option) shortcuts, even when you set them by hand, which is why the
Little Window shortcuts differ from Arc's. You can change any of them on `chrome://extensions/shortcuts`.

## How it differs from Arc

Chrome extensions can't change Chrome's own windows, so a few things work differently:

- **Links from other apps are caught by inference.** Chrome doesn't tell extensions where a tab came from. With
  the add-on on, Chromarc treats a tab that starts loading a new address while Chrome is in the background, or
  within a second of Chrome coming back from another app, as a link from another app, and moves that tab into a
  Little Window. The tab shows in your main window for a moment first. It isn't reloaded, so one-time sign-in
  links still work. Left alone: tabs you reopen with ⌘⇧T, tabs restored in the first 10 seconds after Chrome
  starts, and links that launch Chrome when it isn't running. It can get it wrong now and then: a link from
  another app arriving while you're already in Chrome stays a tab, and a new tab opened in the second after
  you switch back to Chrome (a link that opens in a new tab, or one another extension opens) can be caught. This was worked out on macOS; some Linux window
  managers report focus differently and may trigger it when you switch Chrome windows.
- **⌘-click only catches real links.** Links a site opens with its own JavaScript, and `#` links that a web app
  handles itself, open as they normally would. On other links Chromarc takes the click before the page's own
  handlers. A ⌘-click inside a Little Window opens a background tab in your main window. The page you
  clicked on isn't sent as the referrer, so the odd download link that checks for it may refuse to load.
- **Copy URL doesn't work on `chrome://` pages.** Chrome hides those addresses from extensions that only have
  `activeTab`, so a red ! flashes on the Chromarc toolbar icon and the clipboard stays as it was.
- **The toast is best effort.** Chrome doesn't let extensions draw on the Chrome Web Store or the Little Window's
  start page, so there a ✓ flashes on the toolbar icon instead. A page can also hide the toast.
- **Chromarc doesn't run in Incognito windows.** Keeping it out means a Little Window can never open a private
  page in your regular profile.

## Permissions

| Permission       | Why                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------- |
| `activeTab`      | Read the current page's address, and only when you press a Chromarc shortcut or menu item |
| `clipboardWrite` | Put the address on the clipboard                                                        |
| `offscreen`      | Do the clipboard write from a hidden extension page, since the background worker has no DOM |
| `scripting`      | Show the "Copied" toast on the page                                                     |
| `contextMenus`   | The right-click menu items                                                              |
| `search`         | Send what you type in a Little Window to the search engine you've chosen in Chrome     |
| `storage`        | Remember which windows are Little Windows                                               |
| `alarms`         | Reconnect to Ren once a minute while the Ren add-on is on and Ren isn't answering        |

With both add-ons off, Chromarc can't read your pages or browsing history in the background.

**Add-ons.** Turning either add-on on asks Chrome for access to `http` and `https` sites (an optional permission,
so Chrome shows "Read and change all your data on all websites"). The ⌘-click add-on runs a small script on web
pages that only looks at modified clicks on links. The other-apps add-on reads the address of each new tab to
decide whether it came from another app. Neither sends anything anywhere. Turning both off gives the access back.
The Ren add-on doesn't need access to websites. It asks instead to "communicate with cooperating native
applications" (`nativeMessaging`), so it can talk to Ren on your computer, and gives that back when you turn it off.
You can also open the settings from the Chromarc entry in `chrome://extensions` (Details → Extension options).

## Development

The extension is plain JavaScript with no build step. Edit files in `extension/`, then click the reload icon on
Chromarc's card in `chrome://extensions`.

```sh
pnpm install     # downloads Chrome for Testing for the end-to-end tests
pnpm test        # unit tests
pnpm test:e2e    # loads the extension in headless Chrome and checks each feature, then the Ren add-on
pnpm test:manual # macOS: opens a link the way Slack does and checks it lands in a Little Window
pnpm icons       # re-renders the PNG icons from extension/icons/icon.svg
pnpm zip         # packs extension/ into dist/ for the Chrome Web Store
```

The end-to-end test can't press the real shortcuts: Chrome only grants `activeTab` after a real key press or
click. So it loads a copy of the extension with extra permissions and calls the same functions the shortcuts
call.

Ideas and pull requests are welcome.

## License

[MIT](LICENSE). Chromarc isn't affiliated with or endorsed by The Browser Company or Google. Arc is a trademark of
The Browser Company, and Chrome is a trademark of Google.
