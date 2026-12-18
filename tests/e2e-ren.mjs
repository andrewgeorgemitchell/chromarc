// End-to-end check of the links-from-Ren add-on (docs/ren-bridge.md) in a real
// Chrome (Chrome for Testing, headless), through a real native messaging
// connection: Chrome starts tests/fixtures/ren-host.mjs, which relays to a
// stand-in Ren in this script.
//
// The test copy of the extension uses its own host name, so it can never
// reach a real Ren, and has "nativeMessaging", "tabs" and site access built
// in, because headless Chrome can't answer a permission prompt.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const HOST = 'com.amwebdev.ren.chromarc.e2e';
// The second stands for a Ren app that isn't installed: "not found" is normal.
const MISSING_HOST = 'com.amwebdev.ren.chromarc.e2e.missing';
const source = fileURLToPath(new URL('../extension/', import.meta.url));
const hostScript = fileURLToPath(new URL('./fixtures/ren-host.mjs', import.meta.url));
const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'chromarc-e2e-ren-'));
const extensionDir = join(scratch, 'extension');
const userDataDir = join(scratch, 'profile');
cpSync(source, extensionDir, { recursive: true });
const manifest = JSON.parse(readFileSync(join(extensionDir, 'manifest.json'), 'utf8'));
manifest.permissions.push('nativeMessaging', 'tabs');
manifest.optional_permissions = [];
manifest.host_permissions = ['<all_urls>'];
writeFileSync(join(extensionDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
const bridgeFile = join(extensionDir, 'ren-bridge.js');
const bridge = readFileSync(bridgeFile, 'utf8');
const hostsLine = /^const REN_HOSTS = .*$/m;
assert.match(bridge, hostsLine, 'host names to replace');
writeFileSync(bridgeFile, bridge.replace(hostsLine, `const REN_HOSTS = ['${HOST}', '${MISSING_HOST}'];`));

// Pages the links point at. Each request is a load that reached the network.
const hits = {};
const server = createServer((req, res) => {
  hits[req.url] = (hits[req.url] ?? 0) + 1;
  const spent = req.url.startsWith('/one-use') && hits[req.url] > 1;
  res.statusCode = spent ? 410 : 200;
  res.setHeader('content-type', 'text/html');
  res.end(
    `<!doctype html><title>${spent ? 'spent' : 'fresh'}</title>` +
      `<input id="note" aria-label="note"><div style="height:4000px">${req.url}</div>`,
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

// The stand-in Ren: one entry per connection the host makes.
const connections = [];
const ren = createTcpServer((socket) => {
  const connection = { socket, messages: [], closed: false, hostPid: undefined };
  connections.push(connection);
  socket.setEncoding('utf8');
  let lines = '';
  socket.on('data', (chunk) => {
    lines += chunk;
    let end;
    while ((end = lines.indexOf('\n')) >= 0) {
      const message = JSON.parse(lines.slice(0, end));
      lines = lines.slice(end + 1);
      if (message.type === '__host') {
        connection.hostPid = message.pid;
        continue;
      }
      connection.messages.push(message);
      connection.onMessage?.(message);
    }
  });
  socket.on('close', () => {
    connection.closed = true;
  });
  socket.on('error', () => {});
});
await new Promise((resolve) => ren.listen(0, '127.0.0.1', resolve));
const send = (connection, message) => connection.socket.write(`${JSON.stringify(message)}\n`);
const hostPids = () => new Set(connections.map((c) => c.hostPid).filter(Boolean));
const renPort = ren.address().port;
// Ren quits: stop listening and drop every connection.
async function stopRen() {
  await new Promise((resolve) => {
    ren.close(resolve);
    for (const c of connections) c.socket.destroy();
  });
}
const startRen = () => new Promise((resolve) => ren.listen(renPort, '127.0.0.1', resolve));

// Register the host where this Chrome looks: the profile folder on macOS and
// Linux, the current user's registry on Windows.
const hostManifest = (path) => ({
  name: HOST,
  description: 'Chromarc end-to-end test host',
  path,
  type: 'stdio',
  allowed_origins: [],
});
const registryKeys = ['Google\\Chrome', 'Google\\Chrome for Testing', 'Chromium'].map(
  (product) => `HKCU\\Software\\${product}\\NativeMessagingHosts\\${HOST}`,
);
let hostManifestPath;
function registerHost(extensionId) {
  const allowed = [`chrome-extension://${extensionId}/`];
  if (process.platform === 'win32') {
    const launcher = join(scratch, 'ren-host.bat');
    writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${hostScript}" %*\r\n`);
    hostManifestPath = join(scratch, `${HOST}.json`);
    writeFileSync(hostManifestPath, JSON.stringify({ ...hostManifest(launcher), allowed_origins: allowed }));
    for (const key of registryKeys) execFileSync('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', hostManifestPath, '/f'], { stdio: 'ignore' });
  } else {
    const launcher = join(scratch, 'ren-host.sh');
    writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${hostScript}" "$@"\n`, { mode: 0o755 });
    const dir = join(userDataDir, 'NativeMessagingHosts');
    mkdirSync(dir, { recursive: true });
    hostManifestPath = join(dir, `${HOST}.json`);
    writeFileSync(hostManifestPath, JSON.stringify({ ...hostManifest(launcher), allowed_origins: allowed }));
  }
}
function unregisterHost() {
  if (process.platform !== 'win32') return;
  for (const key of registryKeys) {
    try {
      execFileSync('reg', ['delete', key, '/f'], { stdio: 'ignore' });
    } catch {
      // Never added.
    }
  }
}

// The extension id comes from its folder, so it's known before Chrome starts.
const browser = await puppeteer.launch({
  headless: true,
  pipe: true,
  userDataDir,
  enableExtensions: [extensionDir],
  env: { ...process.env, CHROMARC_E2E_REN_PORT: String(renPort) },
});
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

const until = async (fn, what, timeout = 8000) => {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  const workerTarget = await browser.waitForTarget(
    (target) => target.type() === 'service_worker' && target.url().endsWith('/background.js'),
  );
  const sw = await workerTarget.worker();
  const extensionId = new URL(workerTarget.url()).host;
  const call = (fn, ...args) => sw.evaluate(fn, ...args);
  registerHost(extensionId);

  // Every tab and window Chrome creates from here on, to catch a tab that
  // shows in a normal window even for a moment.
  await call(() => {
    globalThis.created = [];
    chrome.windows.onCreated.addListener((w) => globalThis.created.push({ what: 'window', type: w.type }));
    chrome.tabs.onCreated.addListener(async (t) => {
      const w = await chrome.windows.get(t.windowId).catch(() => null);
      globalThis.created.push({ what: 'tab', type: w?.type, url: t.pendingUrl || t.url });
    });
  });
  const createdSince = async (mark) => (await call(() => globalThis.created)).slice(mark);
  const createdCount = async () => (await call(() => globalThis.created)).length;

  const popupsWithUrl = (url) =>
    call(async (u) => {
      const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['popup'] });
      return windows.filter((w) => w.tabs.some((t) => (t.pendingUrl || t.url) === u)).map((w) => w.id);
    }, url);
  const tabsWithUrl = (url) =>
    call(async (u) => {
      const windows = await chrome.windows.getAll({ populate: true });
      return windows.flatMap((w) => w.tabs.map((t) => ({ id: t.id, windowType: w.type, url: t.pendingUrl || t.url }))).filter((t) => t.url === u);
    }, url);
  const status = () => call(async () => (await chrome.storage.session.get('renBridgeStatus')).renBridgeStatus);
  const setAddons = (on) =>
    call(async (o) => {
      await chrome.storage.sync.set({
        'addon:cmdClick': false,
        'addon:externalLinks': Boolean(o.externalLinks),
        'addon:renLinks': Boolean(o.renLinks),
      });
      await syncAddons();
    }, on);
  const live = () => connections.filter((c) => !c.closed);
  const answers = (connection, id) => connection.messages.filter((m) => m.id === id);
  // Sends an open and waits for its result. Returns only this send's answers.
  async function deliver(connection, id, url, extra = {}) {
    const before = answers(connection, id).length;
    send(connection, { type: 'open', id, url, ...extra });
    await until(() => answers(connection, id).slice(before).some((m) => m.type === 'result'), `result for ${id}`);
    return answers(connection, id).slice(before);
  }

  let ren1;
  await step("Ren: the manifest key gives Chromarc the id Ren's host allows", async () => {
    assert.equal(extensionId, 'ggohiddjefdkdnidjidppfmignmgkglc');
  });

  await step('Ren: off by default, so Chromarc never starts the host', async () => {
    await pause(500);
    assert.equal(connections.length, 0);
    assert.equal(await status(), 'off');
  });

  await step('Ren: turning the add-on on connects, says hello, and is connected once Ren says welcome', async () => {
    await setAddons({ renLinks: true });
    ren1 = await until(() => live()[0], 'a connection from the host');
    const hello = await until(() => ren1.messages.find((m) => m.type === 'hello'), 'hello');
    assert.equal(hello.v, 1);
    assert.match(hello.instanceId, /^[0-9a-f-]{36}$/);
    assert.equal(hello.version, manifest.version);
    assert.equal(typeof hello.startedAt, 'number');
    assert.deepEqual(hello.features, ['profiles', 'active', 'reopen', 'close']);
    // The second host isn't installed: that's normal, and doesn't hide the first.
    assert.equal(await status(), 'waiting');
    send(ren1, { type: 'welcome', v: 1 });
    await until(async () => (await status()) === 'connected', 'connected status');
    send(ren1, { type: 'ping', ref: 'p1' });
    await until(() => ren1.messages.some((m) => m.type === 'pong' && m.ref === 'p1'), 'pong');
  });

  await step('Ren: a link opens straight into a Little Window, with no tab in the main window first', async () => {
    const url = `${origin}/ren/first`;
    const mark = await createdCount();
    const replies = await deliver(ren1, 'link-first', url);
    assert.deepEqual(replies.map((m) => (m.type === 'result' ? m.status : m.type)), ['received', 'opened']);
    const [windowId] = await popupsWithUrl(url);
    assert.equal(replies[1].windowId, windowId);
    assert.ok((await call(() => getLittleWindowIds())).includes(windowId), 'a Little Window, so ⌥⇧O works on it');
    await until(() => hits['/ren/first'] === 1, 'the page to load');
    const created = await createdSince(mark);
    assert.deepEqual(created.filter((c) => c.type !== 'popup'), [], 'nothing created outside the popup');
    assert.deepEqual((await tabsWithUrl(url)).map((t) => t.windowType), ['popup']);
  });

  await step('Ren: the same link sent again is a duplicate and loads nothing', async () => {
    const replies = await deliver(ren1, 'link-first', `${origin}/ren/first`);
    assert.deepEqual(replies, [{ type: 'result', id: 'link-first', status: 'duplicate' }], 'no second "received"');
    await pause(300);
    assert.equal(hits['/ren/first'], 1);
    assert.equal((await popupsWithUrl(`${origin}/ren/first`)).length, 1);
  });

  await step('Ren: closing the Little Window leaves no tab behind', async () => {
    const [windowId] = await popupsWithUrl(`${origin}/ren/first`);
    await call((id) => chrome.windows.remove(id), windowId);
    await until(async () => (await tabsWithUrl(`${origin}/ren/first`)).length === 0, 'the tab to go');
    await until(async () => !(await call(() => getLittleWindowIds())).includes(windowId), 'Little Window id cleanup');
  });

  await step('Ren: a one-use link loads once, and Open in main window keeps it without reloading', async () => {
    const url = `${origin}/one-use?token=synthetic-1`;
    await deliver(ren1, 'link-one-use', url);
    const [windowId] = await popupsWithUrl(url);
    const [tab] = await until(async () => {
      const tabs = await call((id) => chrome.tabs.query({ windowId: id }), windowId);
      return tabs[0]?.status === 'complete' && tabs;
    }, 'the page to load');
    assert.equal(tab.title, 'fresh');
    // What the right-click menu's Open in main window calls.
    assert.equal(await call((t) => handleMenuClick({ menuItemId: 'little-window-to-main' }, t), tab), true);
    const after = await tabsWithUrl(url);
    assert.deepEqual(after.map((t) => [t.id, t.windowType]), [[tab.id, 'normal']], 'the same tab, now in the main window');
    assert.equal((await call((id) => chrome.tabs.get(id), tab.id)).title, 'fresh');
    assert.equal(hits['/one-use?token=synthetic-1'], 1, 'loaded once');
    await call((id) => chrome.tabs.remove(id), tab.id);
  });

  await step('Ren: ⌥⇧O moves the live page with what you typed and where you scrolled', async () => {
    const url = `${origin}/ren/form`;
    await deliver(ren1, 'link-form-1', url);
    const target = await browser.waitForTarget((t) => t.url() === url && t.type() === 'page');
    const page = await target.page();
    await page.waitForSelector('#note');
    await page.type('#note', 'unsaved text');
    await page.evaluate(() => window.scrollTo(0, 1500));
    const [windowId] = await popupsWithUrl(url);
    // What the ⌥⇧O shortcut calls.
    const moved = await call(async (id) => handleCommand('little-window-to-main', (await chrome.tabs.query({ windowId: id }))[0]), windowId);
    assert.equal(moved, true);
    assert.deepEqual((await tabsWithUrl(url)).map((t) => t.windowType), ['normal']);
    assert.equal(await page.$eval('#note', (input) => input.value), 'unsaved text');
    assert.equal(await page.evaluate(() => window.scrollY), 1500);
    assert.equal(hits['/ren/form'], 1);
    await until(async () => (await call((id) => chrome.windows.getAll().then((ws) => ws.some((w) => w.id === id)), windowId)) === false, 'the Little Window to close');
    await page.close();
  });

  await step('Ren: Ren quitting mid-delivery leaves the host connected, and a resend is a duplicate', async () => {
    const url = `${origin}/ren/interrupted`;
    const pidsBefore = hostPids().size;
    // Ren goes away right after Chromarc says it received the link, before the result.
    ren1.onMessage = (m) => {
      if (m.type === 'received' && m.id === 'link-ren-quit') ren1.socket.destroy();
    };
    send(ren1, { type: 'open', id: 'link-ren-quit', url });
    await until(() => ren1.closed, 'Ren to drop');
    assert.equal(answers(ren1, 'link-ren-quit').some((m) => m.type === 'result'), false, 'Ren never saw the result');
    // The host reattaches to Ren and replays the hello; Chrome's connection never closed.
    const ren2 = await until(() => live()[0], 'the host to reattach');
    await until(() => ren2.messages.some((m) => m.type === 'hello'), 'the replayed hello');
    assert.equal(hostPids().size, pidsBefore, 'the same host process');
    send(ren2, { type: 'welcome', v: 1 });
    // A Ren that wrongly sends it again gets "duplicate".
    const replies = await deliver(ren2, 'link-ren-quit', url);
    assert.deepEqual(replies, [{ type: 'result', id: 'link-ren-quit', status: 'duplicate' }]);
    await pause(300);
    assert.equal(hits['/ren/interrupted'], 1);
    assert.equal((await popupsWithUrl(url)).length, 1);
    ren1 = ren2;
  });

  await step('Ren: the host crashing mid-delivery makes Chromarc reconnect, and a resend is a duplicate', async () => {
    const url = `${origin}/ren/host-crash`;
    const pidsBefore = hostPids().size;
    ren1.onMessage = (m) => {
      if (m.type === 'received' && m.id === 'link-host-crash') send(ren1, { type: '__exit' });
    };
    send(ren1, { type: 'open', id: 'link-host-crash', url });
    await until(() => ren1.closed, 'the host to exit');
    const ren2 = await until(() => live()[0], 'Chromarc to start the host again', 10_000);
    await until(() => ren2.messages.some((m) => m.type === 'hello'), 'hello from the new host');
    assert.equal(hostPids().size, pidsBefore + 1, 'a new host process');
    send(ren2, { type: 'welcome', v: 1 });
    const replies = await deliver(ren2, 'link-host-crash', url);
    assert.deepEqual(replies, [{ type: 'result', id: 'link-host-crash', status: 'duplicate' }]);
    await pause(300);
    assert.equal(hits['/ren/host-crash'], 1);
    assert.equal((await popupsWithUrl(url)).length, 1);
    ren1 = ren2;
  });

  await step("Ren: while Ren is closed the host stays connected, Chromarc waits without reconnecting, and resumes when Ren is back", async () => {
    const pidsBefore = hostPids().size;
    await stopRen();
    await until(async () => (await status()) === 'waiting', 'waiting status');
    await pause(2500);
    await startRen();
    const back = await until(() => live()[0], 'the host to reattach', 10_000);
    await until(() => back.messages.some((m) => m.type === 'hello'), 'the replayed hello');
    assert.equal(hostPids().size, pidsBefore, 'no new host while Ren was closed');
    send(back, { type: 'welcome', v: 1 });
    await until(async () => (await status()) === 'connected', 'connected again');
    const replies = await deliver(back, 'link-after-restart', `${origin}/ren/after-restart`);
    assert.equal(replies.at(-1).status, 'opened');
    ren1 = back;
  });

  await step("Ren: links from other apps add-on doesn't catch a delivered link again", async () => {
    await setAddons({ renLinks: true, externalLinks: true });
    // What Chromarc sees when Chrome is in the background.
    await call(() => chrome.storage.session.set({ sessionStartedAt: 1, chromeFocus: { windowId: -1, at: Date.now() } }));
    const url = `${origin}/ren/background`;
    const mark = await createdCount();
    const replies = await deliver(ren1, 'link-background', url);
    await pause(700);
    const tabs = await tabsWithUrl(url);
    assert.equal(tabs.length, 1);
    assert.equal(tabs[0].windowType, 'popup');
    assert.equal((await call((id) => chrome.tabs.get(id), tabs[0].id)).windowId, replies.at(-1).windowId, 'not moved');
    assert.deepEqual((await createdSince(mark)).filter((c) => c.type !== 'popup'), []);
    assert.equal(hits['/ren/background'], 1);
    await setAddons({ renLinks: true });
  });

  await step('Ren: a link can open without taking focus', async () => {
    const replies = await deliver(ren1, 'link-unfocused', `${origin}/ren/quiet`, { focused: false });
    assert.equal(replies.at(-1).status, 'opened');
  });

  await step('Ren: unsafe or malformed messages are refused and open nothing', async () => {
    const mark = await createdCount();
    const refused = async (id, url) => (await deliver(ren1, id, url)).map(({ status, reason }) => `${status}:${reason}`);
    assert.deepEqual(await refused('link-javascript', 'javascript:alert(1)'), ['refused:scheme']);
    assert.deepEqual(await refused('link-file-url', 'file:///etc/hosts'), ['refused:scheme']);
    assert.deepEqual(await refused('link-too-long', `${origin}/${'a'.repeat(16_384)}`), ['refused:length']);
    assert.deepEqual(await refused('short', `${origin}/ren/short-id`), ['refused:id']);
    send(ren1, { type: 'closeAll' });
    send(ren1, { type: 'open', id: 12345678, url: `${origin}/ren/x` });
    send(ren1, { type: 'prove', nonce: 'not-a-ren-nonce' });
    await until(() => ren1.messages.filter((m) => m.type === 'error').length === 3, 'three errors');
    assert.deepEqual(ren1.messages.filter((m) => m.type === 'error').map((m) => m.reason), ['unknown-type', 'id', 'nonce']);
    await pause(300);
    assert.deepEqual(await createdSince(mark), []);
  });

  await step('Ren: prove writes the nonce where Ren can find this profile', async () => {
    const nonce = 'ren-proof-0b5c3d2e-6a1f-4c3b-9d7e-2f8a1b4c5d6e';
    send(ren1, { type: 'prove', nonce });
    await until(() => ren1.messages.some((m) => m.type === 'proved' && m.nonce === nonce), 'proved');
    assert.equal(await call(async () => (await chrome.storage.local.get('renBridgeProof')).renBridgeProof), nonce);
  });

  const errorsFrom = (connection) => connection.messages.filter((m) => m.type === 'error').length;
  const reopenMenu = () => call(() => renReopenMenu());
  // A loaded Little Window for `path`, delivered by Ren.
  async function littleWindowAt(path, id) {
    const url = `${origin}${path}`;
    await deliver(ren1, id, url);
    const [windowId] = await popupsWithUrl(url);
    const [tab] = await until(async () => {
      const tabs = await call((w) => chrome.tabs.query({ windowId: w }), windowId);
      return tabs[0]?.status === 'complete' && tabs;
    }, 'the page to load');
    return { url, windowId, tab };
  }

  await step('Profiles: a plain v1 Ren gets no reopen menu, and profiles and close stay unknown to it', async () => {
    const before = errorsFrom(ren1);
    send(ren1, { type: 'profiles', profiles: [{ id: 'work', name: 'Work' }] });
    send(ren1, { type: 'close', windowId: 1 });
    await until(() => errorsFrom(ren1) === before + 2, 'two errors');
    assert.deepEqual(ren1.messages.filter((m) => m.type === 'error').slice(-2).map((m) => m.reason), ['unknown-type', 'unknown-type']);
    assert.deepEqual(await reopenMenu(), []);
  });

  await step('Profiles: a Ren that lists them gets one reopen item per profile', async () => {
    send(ren1, { type: 'welcome', v: 1, features: ['profiles', 'active', 'reopen', 'close'] });
    send(ren1, { type: 'profiles', profiles: [{ id: 'work', name: 'Work & Co' }, { id: 'home', name: 'Home 100%' }] });
    const menu = await until(async () => {
      const items = await reopenMenu();
      return items.length === 2 && items;
    }, 'the reopen menu');
    assert.deepEqual(menu, [
      { id: 'reopen-in-profile:0:work', title: 'Work && Co' },
      { id: 'reopen-in-profile:0:home', title: 'Home 100\uFF05' },
    ]);
    // A bad list changes nothing.
    const before = errorsFrom(ren1);
    send(ren1, { type: 'profiles', profiles: [{ id: 'bad id', name: 'X' }] });
    await until(() => errorsFrom(ren1) === before + 1, 'an error');
    assert.equal(ren1.messages.filter((m) => m.type === 'error').at(-1).reason, 'profiles');
    assert.equal((await reopenMenu()).length, 2);
  });

  let reopened;
  await step("Profiles: Reopen sends Ren the Little Window's page, loads nothing, and keeps the window", async () => {
    reopened = await littleWindowAt('/ren/reopen?step=2', 'link-reopen-1');
    const mark = await createdCount();
    assert.equal(await call((t) => handleMenuClick({ menuItemId: 'reopen-in-profile:0:work' }, t), reopened.tab), true);
    const message = await until(() => ren1.messages.find((m) => m.type === 'reopen'), 'the reopen request');
    assert.deepEqual(Object.keys(message).sort(), ['profile', 'ref', 'type', 'url', 'windowId']);
    assert.equal(message.url, reopened.url);
    assert.equal(message.profile, 'work');
    assert.equal(message.windowId, reopened.windowId);
    assert.match(message.ref, /^[0-9a-f-]{36}$/);
    await pause(300);
    assert.equal(hits['/ren/reopen?step=2'], 1, 'Chromarc never reloads it');
    assert.deepEqual(await createdSince(mark), []);
    assert.equal((await popupsWithUrl(reopened.url)).length, 1, 'the original stays until Ren asks');
  });

  await step('Profiles: Reopen is refused for a profile Ren never listed, a normal window and the start page', async () => {
    const sent = () => ren1.messages.filter((m) => m.type === 'reopen').length;
    const before = sent();
    assert.equal(await call((t) => handleMenuClick({ menuItemId: 'reopen-in-profile:0:nobody' }, t), reopened.tab), false);
    assert.equal(await call((t) => handleMenuClick({ menuItemId: 'reopen-in-profile:1:work' }, t), reopened.tab), false);
    const normal = await call(async (u) => {
      const w = await chrome.windows.create({ url: u, type: 'normal', focused: false });
      return (await chrome.tabs.query({ windowId: w.id }))[0];
    }, `${origin}/ren/normal`);
    await until(async () => (await call((id) => chrome.tabs.get(id), normal.id)).url, 'the normal tab');
    const normalTab = await call((id) => chrome.tabs.get(id), normal.id);
    assert.equal(await call((t) => handleMenuClick({ menuItemId: 'reopen-in-profile:0:work' }, t), normalTab), false);
    const start = await call(async () => (await chrome.tabs.query({ windowId: (await openLittleWindow()).id }))[0]);
    const startTab = await until(async () => {
      const t = await call((id) => chrome.tabs.get(id), start.id);
      return t.url && t;
    }, 'the start page');
    assert.equal(await call((t) => handleMenuClick({ menuItemId: 'reopen-in-profile:0:work' }, t), startTab), false);
    await pause(300);
    assert.equal(sent(), before);
    await call((ids) => Promise.all(ids.map((id) => chrome.windows.remove(id))), [normalTab.windowId, startTab.windowId]);
  });

  await step('Profiles: close closes a Little Window, and refuses any other window', async () => {
    const normal = await call(async (u) => (await chrome.windows.create({ url: u, type: 'normal', focused: false })).id, `${origin}/ren/keep`);
    const closedReplies = () => ren1.messages.filter((m) => m.type === 'closed');
    send(ren1, { type: 'close', windowId: normal });
    send(ren1, { type: 'close', windowId: 987654 });
    await until(() => closedReplies().length >= 2, 'two answers');
    assert.deepEqual(closedReplies().slice(-2), [
      { type: 'closed', windowId: normal, status: 'refused' },
      { type: 'closed', windowId: 987654, status: 'refused' },
    ]);
    assert.equal(await call((id) => chrome.windows.get(id).then(() => true, () => false), normal), true, 'the normal window stays');
    send(ren1, { type: 'close', windowId: reopened.windowId });
    await until(() => closedReplies().length >= 3, 'the answer');
    assert.deepEqual(closedReplies().at(-1), { type: 'closed', windowId: reopened.windowId, status: 'closed' });
    await until(async () => (await popupsWithUrl(reopened.url)).length === 0, 'the Little Window to close');
    assert.equal(hits['/ren/reopen?step=2'], 1);
    await call((id) => chrome.windows.remove(id), normal);
  });

  await step('Profiles: Ren hears once when focus comes into this profile, with no window or page', async () => {
    const actives = () => ren1.messages.filter((m) => m.type === 'active');
    const before = actives().length;
    const windowId = await call(async () => (await chrome.windows.getAll())[0].id);
    await call((id) => {
      noteRenFocus(chrome.windows.WINDOW_ID_NONE);
      noteRenFocus(id);
      noteRenFocus(id);
    }, windowId);
    await until(() => actives().length === before + 1, 'one active');
    assert.deepEqual(actives().at(-1), { type: 'active' });
    await call(() => noteRenFocus(chrome.windows.WINDOW_ID_NONE));
    await pause(300);
    assert.equal(actives().length, before + 1, 'nothing when focus leaves');
  });

  await step('Ren: a version goodbye closes the connection and Chromarc leaves the host alone', async () => {
    const pidsBefore = hostPids().size;
    send(ren1, { type: 'bye', reason: 'version' });
    await until(() => ren1.closed, 'the host to close');
    await until(async () => (await status()) === 'version', 'version status');
    assert.deepEqual(await reopenMenu(), [], 'the profiles go with Ren');
    await call(() => syncRenBridge()); // what the minute alarm does
    await pause(2500);
    assert.equal(hostPids().size, pidsBefore, 'no reconnect');
    assert.equal(live().length, 0);
  });

  await step('Ren: turning the add-on off and on again clears the goodbye and connects', async () => {
    await setAddons({});
    assert.equal(await status(), 'off');
    await setAddons({ renLinks: true });
    ren1 = await until(() => live()[0], 'a new connection');
    await until(() => ren1.messages.some((m) => m.type === 'hello'), 'hello');
  });

  await step('Ren: turning the add-on off disconnects and stays off', async () => {
    const before = connections.length;
    await setAddons({});
    await until(() => ren1.closed, 'the connection to close');
    assert.equal(await status(), 'off');
    await pause(2500);
    assert.equal(connections.length, before, 'no reconnect');
    assert.equal(await call(() => chrome.alarms.get('ren-bridge')), undefined);
  });

  await step("Ren: with no host installed, Chromarc says Ren isn't available and keeps the add-on on", async () => {
    unregisterHost();
    if (process.platform !== 'win32') rmSync(hostManifestPath);
    await setAddons({ renLinks: true });
    await until(async () => (await status()) === 'unavailable', 'unavailable status');
    assert.ok(await call(() => chrome.alarms.get('ren-bridge')), 'the minute alarm retries');
    await setAddons({});
  });
} finally {
  await browser.close();
  server.close();
  ren.close();
  unregisterHost();
  rmSync(scratch, { recursive: true, force: true });
}

// The real manifest: without Chrome's permission the add-on never connects.
{
  const real = await puppeteer.launch({ headless: true, pipe: true, enableExtensions: [source] });
  try {
    const target = await real.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'));
    const sw = await target.worker();
    await step('Ren: without the permission, the add-on stays off', async () => {
      const state = await sw.evaluate(async () => {
        await chrome.storage.sync.set({ 'addon:renLinks': true });
        await syncAddons();
        return {
          status: (await chrome.storage.session.get('renBridgeStatus')).renBridgeStatus,
          connectNative: typeof chrome.runtime.connectNative,
          alarm: (await chrome.alarms.get('ren-bridge')) ?? null,
        };
      });
      assert.deepEqual(state, { status: 'off', connectNative: 'undefined', alarm: null });
    });
  } finally {
    await real.close();
  }
}

if (failed) process.exit(1);
console.log('All Ren end-to-end checks passed.');
