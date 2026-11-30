// Manual check (macOS only, opens a visible Chrome window for a few seconds):
// opens a link the way another app does (`open -a`) and prints whether the
// links-from-other-apps add-on moved it into a Little Window.
//
//   node tests/manual/external-open.mjs
//
// It loads a copy of the extension with site access built in, because the
// permission prompt can't be clicked from a script.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import puppeteer from 'puppeteer';

const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'chromarc-manual-'));
const ext = join(scratch, 'extension');
cpSync(fileURLToPath(new URL('../../extension/', import.meta.url)), ext, { recursive: true });
const manifest = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
manifest.permissions.push('tabs');
manifest.host_permissions = ['<all_urls>'];
writeFileSync(join(ext, 'manifest.json'), JSON.stringify(manifest));
const hits = {};
const server = createServer((req, res) => { hits[req.url] = (hits[req.url] || 0) + 1; res.setHeader('content-type','text/html'); res.end(`<title>${req.url}</title>${req.url}`); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({ headless: false, pipe: true, enableExtensions: [ext] });
const app = browser.process().spawnfile.replace(/\/Contents\/MacOS\/.*$/, '');
const appName = app.split('/').pop().replace(/\.app$/, '');
const sw = await (await browser.waitForTarget((t) => t.type() === 'service_worker')).worker();
const page = await browser.newPage();
await page.goto(`${origin}/start`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sw.evaluate(async () => {
  await chrome.storage.sync.set({ 'addon:externalLinks': true });
  await chrome.storage.session.set({ sessionStartedAt: 1 });
});
execFileSync('open', ['-a', app]);
await sleep(1200);
console.log('focus after activating Chrome:', JSON.stringify(await sw.evaluate(() => chrome.storage.session.get('chromeFocus'))));
execFileSync('osascript', ['-e', 'tell application "Finder" to activate']);
await sleep(800);
console.log('focus before open:', JSON.stringify(await sw.evaluate(() => chrome.storage.session.get('chromeFocus'))));
execFileSync('open', ['-a', app, `${origin}/real-external?token=1`]);
await sleep(2000);
// A second link in the same session, after switching away again.
execFileSync('osascript', ['-e', 'tell application "Finder" to activate']);
await sleep(800);
console.log('focus before second open:', JSON.stringify(await sw.evaluate(() => chrome.storage.session.get('chromeFocus'))));
execFileSync('open', ['-a', app, `${origin}/second-external`]);
await sleep(2000);
const windows = await sw.evaluate(async () => (await chrome.windows.getAll({ populate: true })).map((w) => ({ type: w.type, tabs: w.tabs.map((t) => t.url) })));
console.log(JSON.stringify(windows, null, 1));
console.log('hits:', JSON.stringify(hits));
const inPopups = windows.filter((w) => w.type === 'popup').flatMap((w) => w.tabs);
const expected = [`${origin}/real-external?token=1`, `${origin}/second-external`];
const ok =
  expected.every((u) => inPopups.includes(u)) &&
  hits['/real-external?token=1'] === 1 &&
  hits['/second-external'] === 1;
console.log(ok ? 'PASS: both links moved into Little Windows and loaded once.' : 'FAIL');
process.exitCode = ok ? 0 : 1;
await browser.close();
server.close();
rmSync(scratch, { recursive: true });
