// Packs extension/ into dist/chromarc-<version>.zip for the Chrome Web Store.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(readFileSync(`${root}extension/manifest.json`, 'utf8'));
const out = `${root}dist/chromarc-${manifest.version}.zip`;
const staging = `${root}dist/staging`;

mkdirSync(`${root}dist`, { recursive: true });
rmSync(out, { force: true });
rmSync(staging, { recursive: true, force: true });
cpSync(`${root}extension`, staging, { recursive: true });
// The Web Store refuses a manifest with a `key` and gives the extension its
// own id. The key only pins the id of copies loaded unpacked
// (docs/ren-bridge.md, "Chromarc's id").
delete manifest.key;
writeFileSync(`${staging}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);
execFileSync('zip', ['-r', '-X', out, '.', '-x', 'icons/icon.svg', '-x', '.*'], {
  cwd: staging,
  stdio: 'inherit',
});
rmSync(staging, { recursive: true, force: true });
// The MIT license asks for its notice to travel with the code.
execFileSync('zip', ['-j', out, `${root}LICENSE`], { stdio: 'inherit' });
console.log(out);
