// End-to-end check in a real Chrome (Chrome for Testing, headless).
//
// Chrome can't press an extension's keyboard shortcut from a test, and the
// activeTab grant only comes with a real key press or click. So this loads a
// copy of the extension with "tabs" and "<all_urls>" added, then calls the
// same functions the shortcuts call from inside the service worker.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const source = fileURLToPath(new URL('../extension/', import.meta.url));
const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'chromarc-e2e-'));
const extensionDir = join(scratch, 'extension');
cpSync(source, extensionDir, { recursive: true });
const manifest = JSON.parse(readFileSync(join(extensionDir, 'manifest.json'), 'utf8'));
manifest.permissions.push('tabs', 'sessions');
manifest.host_permissions = ['<all_urls>'];
writeFileSync(join(extensionDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

const hits = {};
const server = createServer((req, res) => {
  hits[req.url] = (hits[req.url] ?? 0) + 1;
  res.setHeader('content-type', 'text/html');
  // A strict CSP, to check the toast still renders on locked-down pages.
  res.setHeader('content-security-policy', "default-src 'none'; style-src 'none'; script-src 'none'");
  res.end(`<!doctype html><title>${req.url}</title><a href="/linked">link</a><p>${req.url}</p>`);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

// On macOS, keep whatever text you had on the clipboard.
const savedClipboard = process.platform === 'darwin' ? execFileSync('pbpaste', { encoding: 'utf8' }) : null;

const browser = await puppeteer.launch({ headless: true, pipe: true, enableExtensions: [extensionDir] });
let failed = false;

async function step(name, fn) {
  try {
    await fn();
    console.log(`✔ ${name}`);
  } catch (error) {
    failed = true;
    console.log(`✘ ${name}\n  ${error.stack?.split('\n').slice(0, 8).join('\n  ')}`);
  }
}

const until = async (fn, what, timeout = 5000) => {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

try {
  const workerTarget = await browser.waitForTarget(
    (target) => target.type() === 'service_worker' && target.url().endsWith('/background.js'),
  );
  const sw = await workerTarget.worker();
  const extensionId = new URL(workerTarget.url()).host;
  const call = (fn, ...args) => sw.evaluate(fn, ...args);

  const page = await browser.newPage();
  await page.goto(`${origin}/hello?x=1`);
  await page.bringToFront();
  await browser.defaultBrowserContext().overridePermissions(origin, ['clipboard-read', 'clipboard-write']);
  const readClipboard = async (p = page) => {
    await p.bringToFront();
    return p.evaluate(() => navigator.clipboard.readText());
  };

  await step('suggested shortcuts', async () => {
    const commands = await call(() => chrome.commands.getAll());
    for (const command of commands) console.log(`    ${command.name}: ${command.shortcut || '(not assigned)'}`);
    assert.deepEqual(commands.map((c) => c.name).filter((n) => n !== '_execute_action').sort(), ['copy-url', 'little-window-to-main', 'open-little-window']);
  });

  await step('copy URL writes the clipboard and shows a toast', async () => {
    const ok = await call(async (url) => copyTabUrl((await chrome.tabs.query({ url }))[0]), `${origin}/hello?x=1`);
    assert.equal(ok, true);
    assert.equal(await readClipboard(), `${origin}/hello?x=1`);
    assert.equal(await page.evaluate(() => !!document.querySelector('[data-chromarc-toast]')), true);
    await until(() => page.evaluate(() => !document.querySelector('[data-chromarc-toast]')), 'toast to go away');
  });

  await step('copy URL without access to the address leaves the clipboard alone', async () => {
    // What a chrome:// page looks like with the real (activeTab-only) permissions.
    const tabId = await call(async (url) => (await chrome.tabs.query({ url }))[0].id, `${origin}/hello?x=1`);
    const ok = await call((id) => copyTabUrl({ id }), tabId);
    assert.equal(ok, false);
    assert.equal(await call((id) => chrome.action.getBadgeText({ tabId: id }), tabId), '!');
    assert.equal(await readClipboard(), `${origin}/hello?x=1`);
  });

  let little;
  await step('Little Window opens as a popup and loads a typed address', async () => {
    little = await call(() => openLittleWindow());
    assert.equal(little.type, 'popup');
    const target = await browser.waitForTarget((t) => t.url() === `chrome-extension://${extensionId}/little.html`);
    const littlePage = await target.page();
    await littlePage.waitForSelector('html[data-ready]');
    await littlePage.type('#query', `${origin.replace('http://', '')}/typed`);
    await Promise.all([littlePage.waitForNavigation(), littlePage.keyboard.press('Enter')]);
    assert.equal(littlePage.url(), `${origin}/typed`);
    assert.deepEqual(await call(() => getLittleWindowIds()), [little.id]);
  });

  await step('copy URL works inside a Little Window', async () => {
    await call(async (id) => copyTabUrl((await chrome.tabs.query({ windowId: id }))[0]), little.id);
    assert.equal(await readClipboard(), `${origin}/typed`);
  });

  await step('a search typed in a Little Window goes to the default search engine', async () => {
    const win = await call(() => openLittleWindow());
    const target = await browser.waitForTarget(
      (t) => t.url() === `chrome-extension://${extensionId}/little.html` && t.type() === 'page',
    );
    const littlePage = await target.page();
    await littlePage.waitForSelector('html[data-ready]');
    await littlePage.type('#query', 'file:///etc/hosts');
    await littlePage.keyboard.press('Enter');
    await littlePage.waitForSelector('#error:not([hidden])');
    await littlePage.click('#query', { count: 3 });
    await littlePage.type('#query', 'chromarc test query');
    await littlePage.keyboard.press('Enter');
    const url = await until(async () => {
      const [tab] = await call((id) => chrome.tabs.query({ windowId: id }), win.id);
      const current = tab.pendingUrl || tab.url;
      return current.includes('chromarc') && !current.startsWith('chrome-extension://') && current;
    }, 'search navigation');
    console.log(`    searched: ${url}`);
    await call((id) => chrome.windows.remove(id), win.id);
  });

  await step('open in main window moves the page there and closes the Little Window', async () => {
    const [{ id: littleTabId }] = await call((id) => chrome.tabs.query({ windowId: id }), little.id);
    const moved = await call(async (id) => littleWindowToMain((await chrome.tabs.query({ windowId: id }))[0]), little.id);
    assert.equal(moved, true);
    const windows = await call(() => chrome.windows.getAll({ populate: true }));
    assert.equal(
      windows.some((w) => w.id === little.id),
      false,
    );
    const main = windows.find((w) => w.type === 'normal' && w.tabs.some((t) => (t.pendingUrl || t.url) === `${origin}/typed`));
    assert.ok(main, 'page should be open in a normal window');
    assert.ok(main.tabs.some((t) => t.id === littleTabId), 'the same tab should have moved, not reloaded');
    assert.equal(hits['/typed'], 1, 'page loaded once');
    await until(async () => (await call(() => getLittleWindowIds())).length === 0, 'Little Window id cleanup');
  });

  await step('a double press of open in main window opens one tab', async () => {
    const win = await call((url) => openLittleWindow(url), `${origin}/double`);
    const results = await call(async (id) => {
      const [tab] = await chrome.tabs.query({ windowId: id });
      const loaded = { ...tab, url: tab.pendingUrl || tab.url };
      return Promise.all([littleWindowToMain(loaded), littleWindowToMain(loaded)]);
    }, win.id);
    assert.deepEqual(results.sort(), [false, true]);
    const tabs = await call((url) => chrome.tabs.query({ url }), `${origin}/double`);
    assert.equal(tabs.length, 1);
  });

  await step('open in main window ignores normal windows', async () => {
    const moved = await call(async (url) => littleWindowToMain((await chrome.tabs.query({ url }))[0]), `${origin}/hello?x=1`);
    assert.equal(moved, false);
  });

  await step("the setup tab's Open Little Window button works", async () => {
    const setup = await browser.newPage();
    await setup.goto(`chrome-extension://${extensionId}/setup.html`);
    const before = (await call(() => chrome.windows.getAll({ windowTypes: ['popup'] }))).length;
    await setup.click('#little');
    await until(async () => (await call(() => chrome.windows.getAll({ windowTypes: ['popup'] }))).length === before + 1, 'Little Window');
    const ids = await call(() => getLittleWindowIds());
    await call((id) => chrome.windows.remove(id), ids.at(-1));
    await setup.close();
  });

  await step('right-click > Open link in Little Window', async () => {
    const win = await call(
      (info) => handleMenuClick(info),
      { menuItemId: 'open-link-in-little-window', linkUrl: `${origin}/linked` },
    );
    assert.equal(win.type, 'popup');
    const [tab] = await call((id) => chrome.tabs.query({ windowId: id }), win.id);
    assert.equal(tab.pendingUrl || tab.url, `${origin}/linked`);
    await call((id) => chrome.windows.remove(id), win.id);
    const ignored = await call(
      (info) => handleMenuClick(info),
      { menuItemId: 'open-link-in-little-window', linkUrl: 'javascript:alert(1)' },
    );
    assert.equal(ignored, undefined);
  });
  // ---- Add-ons -------------------------------------------------------------
  const popupsWithUrl = (url) =>
    call(async (u) => {
      const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['popup'] });
      return windows.filter((w) => w.tabs.some((t) => (t.pendingUrl || t.url) === u)).map((w) => w.id);
    }, url);
  const popupWithUrl = async (url) => (await popupsWithUrl(url))[0] ?? null;
  const normalTabsWithUrl = (url) =>
    call(async (u) => {
      const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
      return windows.flatMap((w) => w.tabs).filter((t) => (t.pendingUrl || t.url) === u).length;
    }, url);
  const setAddons = (on) =>
    call(async (o) => {
      await chrome.storage.sync.set({ 'addon:cmdClick': Boolean(o.cmdClick), 'addon:externalLinks': Boolean(o.externalLinks) });
      await syncAddons();
    }, on);
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  const cmdClickLink = async (p) => {
    await p.bringToFront();
    await p.keyboard.down(modifier);
    await p.click('a');
    await p.keyboard.up(modifier);
  };
  const closeTabsWithUrl = (url) =>
    call(async (u) => {
      for (const t of await chrome.tabs.query({ url: u })) await chrome.tabs.remove(t.id);
    }, url);

  await step('add-on: ⌘-click opens links in a Little Window, including tabs already open', async () => {
    assert.deepEqual(await popupsWithUrl(`${origin}/linked`), [], 'no Little Windows left from earlier steps');
    await setAddons({ cmdClick: true });
    const registered = await call(() => chrome.scripting.getRegisteredContentScripts());
    assert.deepEqual(registered.map((r) => r.id), ['cmd-click']);

    const fresh = await browser.newPage();
    await fresh.goto(`${origin}/fresh`);
    await cmdClickLink(fresh);
    const id = await until(() => popupWithUrl(`${origin}/linked`), 'Little Window from ⌘-click');
    await pause(300);
    assert.equal((await popupsWithUrl(`${origin}/linked`)).length, 1, 'exactly one Little Window');
    assert.equal(await normalTabsWithUrl(`${origin}/linked`), 0);
    await call((w) => chrome.windows.remove(w), id);

    // `page` was open before the add-on was turned on.
    await cmdClickLink(page);
    const id2 = await until(() => popupWithUrl(`${origin}/linked`), 'Little Window from an already-open tab');
    await pause(300);
    assert.equal((await popupsWithUrl(`${origin}/linked`)).length, 1, 'exactly one Little Window');
    await call((w) => chrome.windows.remove(w), id2);
    await fresh.close();
  });

  await step('add-on: ⌘-click ignores clicks a page script fakes', async () => {
    await page.evaluate(() => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true, ctrlKey: !navigator.platform.includes('Mac') });
      document.querySelector('a').dispatchEvent(event);
    });
    await pause(500);
    assert.equal(await popupWithUrl(`${origin}/linked`), null);
    await closeTabsWithUrl(`${origin}/linked`);
  });

  await step('add-on: ⌘-click does nothing special once turned off', async () => {
    await setAddons({ cmdClick: false });
    assert.deepEqual(await call(() => chrome.scripting.getRegisteredContentScripts()), []);
    await pause(300); // let the page's script hear about it
    await cmdClickLink(page);
    await pause(700);
    assert.equal(await popupWithUrl(`${origin}/linked`), null);
    await closeTabsWithUrl(`${origin}/linked`);
  });

  // What Chrome reports when another app opens a link: a fresh tab created
  // while Chrome is in the background, or just after it came back.
  const fakeExternalOpen = (url, focus) =>
    call(async (u, f) => {
      await chrome.storage.session.set({
        sessionStartedAt: 1,
        chromeFocus: { windowId: f.windowId, at: Date.now() - f.ago, cameBackAt: f.fromOutside ? Date.now() - f.ago : undefined },
      });
      return (await chrome.tabs.create({ url: u, active: true })).id;
    }, url, focus);
  const NONE = -1;

  await step('add-on: a link from another app moves into a Little Window without reloading', async () => {
    await setAddons({ externalLinks: true });
    const tabId = await fakeExternalOpen(`${origin}/from-slack?token=1`, { windowId: NONE, ago: 2000 });
    const id = await until(() => popupWithUrl(`${origin}/from-slack?token=1`), 'Little Window for external link');
    const [moved] = await call((w) => chrome.tabs.query({ windowId: w }), id);
    assert.equal(moved.id, tabId, 'the original tab moved');
    assert.equal(await normalTabsWithUrl(`${origin}/from-slack?token=1`), 0);
    await pause(300);
    assert.equal(hits['/from-slack?token=1'], 1, 'the link loaded once');
    await call((w) => chrome.windows.remove(w), id);
  });

  await step('add-on: a link just after Chrome comes back from another app is caught', async () => {
    const windowId = await call(async () => (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id);
    await fakeExternalOpen(`${origin}/just-back`, { windowId, ago: 50, fromOutside: true });
    const id = await until(() => popupWithUrl(`${origin}/just-back`), 'Little Window');
    await call((w) => chrome.windows.remove(w), id);
  });

  await step('add-on: a tab you open while using Chrome stays a tab', async () => {
    const windowId = await call(async () => (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id);
    await fakeExternalOpen(`${origin}/typed-tab`, { windowId, ago: 5000, fromOutside: true });
    // Switching between Chrome windows doesn't count as coming back.
    await fakeExternalOpen(`${origin}/other-window`, { windowId, ago: 50, fromOutside: false });
    await pause(700);
    assert.equal(await popupWithUrl(`${origin}/typed-tab`), null);
    assert.equal(await popupWithUrl(`${origin}/other-window`), null);
    assert.equal(await normalTabsWithUrl(`${origin}/typed-tab`), 1);
  });

  await step('add-on: a reopened tab (⌘⇧T) stays a tab', async () => {
    await call(async (u) => {
      const tab = await chrome.tabs.create({ url: u });
      await new Promise((resolve) => setTimeout(resolve, 500));
      await chrome.tabs.remove(tab.id);
      await chrome.storage.session.set({ sessionStartedAt: 1, chromeFocus: { windowId: -1, at: Date.now() } });
      await chrome.sessions.restore();
    }, `${origin}/reopened`);
    await pause(700);
    assert.equal(await popupWithUrl(`${origin}/reopened`), null);
    assert.equal(await normalTabsWithUrl(`${origin}/reopened`), 1);
  });

  await step('add-on: tabs restored at startup are left alone', async () => {
    await call(async (u) => {
      await chrome.storage.session.set({ sessionStartedAt: Date.now(), chromeFocus: { windowId: -1, at: Date.now() } });
      await chrome.tabs.create({ url: u });
    }, `${origin}/restored`);
    await pause(700);
    assert.equal(await popupWithUrl(`${origin}/restored`), null);
  });

  await step("add-on: open in main window isn't sent back to a Little Window", async () => {
    const win = await call((u) => openLittleWindow(u), `${origin}/keep`);
    await call(async (id) => {
      await chrome.storage.session.set({ sessionStartedAt: 1, chromeFocus: { windowId: -1, at: Date.now() } });
      const [tab] = await chrome.tabs.query({ windowId: id });
      return littleWindowToMain({ ...tab, url: tab.pendingUrl || tab.url });
    }, win.id);
    await pause(700);
    assert.equal(await popupWithUrl(`${origin}/keep`), null);
    assert.equal(await normalTabsWithUrl(`${origin}/keep`), 1);
  });

  await step('a failed focus read settles and later focus changes still record', async () => {
    const result = await call(async () => {
      const get = chrome.storage.session.get;
      chrome.storage.session.get = () => Promise.reject(new Error('test'));
      const snapshot = await snapshotFocus();
      chrome.storage.session.get = get;
      await noteFocus(4242);
      const { chromeFocus } = await chrome.storage.session.get('chromeFocus');
      return { snapshot, windowId: chromeFocus?.windowId };
    });
    assert.deepEqual(result, { snapshot: null, windowId: 4242 });
  });

  await step('turning both add-ons off switches ⌘-click off', async () => {
    // The test copy has site access built in, and headless Chrome can't grant
    // optional access, so giving access back is checked by hand only.
    await setAddons({});
    assert.equal(await call(() => chrome.storage.local.get('cmdClickActive').then((s) => s.cmdClickActive)), false);
    // removeSiteAccess leaves access the manifest requires alone.
    await call(() => removeSiteAccess());
    assert.ok(await call(() => chrome.permissions.contains({ origins: ['https://*/*'] })));
  });
} finally {
  await browser.close();
  server.close();
  rmSync(scratch, { recursive: true });
  if (savedClipboard !== null) {
    const now = execFileSync('pbpaste', { encoding: 'utf8' });
    if (now !== savedClipboard) {
      execFileSync('pbcopy', { input: savedClipboard });
      console.log('(restored your clipboard text)');
    }
  }
}

// The real manifest: an add-on switched on without site access stays off.
{
  const real = await puppeteer.launch({ headless: true, pipe: true, enableExtensions: [source] });
  try {
    const target = await real.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'));
    const sw = await target.worker();
    await step('without site access, the ⌘-click add-on stays off', async () => {
      const state = await sw.evaluate(async () => {
        await chrome.storage.sync.set({ 'addon:cmdClick': true });
        await syncAddons();
        return {
          registered: (await chrome.scripting.getRegisteredContentScripts()).length,
          active: (await chrome.storage.local.get('cmdClickActive')).cmdClickActive,
        };
      });
      assert.deepEqual(state, { registered: 0, active: false });
      // A ⌘-click that reaches the worker anyway opens a normal background tab.
      const result = await sw.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        const before = (await chrome.windows.getAll({ windowTypes: ['popup'] })).length;
        const opened = await openFromRequest('https://example.com/', { tab });
        // This phase has no "tabs" permission, so tab URLs are hidden: look for the
        // new inactive tab right after the sender instead.
        const tabs = await chrome.tabs.query({ windowId: tab.windowId });
        const next = tabs.find((t) => t.index === tab.index + 1);
        const backgroundTab = Boolean(next && !next.active && next.openerTabId === tab.id);
        if (next) await chrome.tabs.remove(next.id);
        return {
          opened,
          popups: (await chrome.windows.getAll({ windowTypes: ['popup'] })).length - before,
          backgroundTab,
        };
      });
      assert.deepEqual(result, { opened: true, popups: 0, backgroundTab: true });
    });
  } finally {
    await real.close();
  }
}

if (failed) process.exit(1);
console.log('All end-to-end checks passed.');
