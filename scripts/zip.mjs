// Packs extension/ into dist/chromarc-<version>.zip for the Chrome Web Store.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(`${root}extension/manifest.json`, 'utf8'));
const out = `${root}dist/chromarc-${version}.zip`;

mkdirSync(`${root}dist`, { recursive: true });
rmSync(out, { force: true });
execFileSync('zip', ['-r', '-X', out, '.', '-x', 'icons/icon.svg', '-x', '.*'], {
  cwd: `${root}extension`,
  stdio: 'inherit',
});
// The MIT license asks for its notice to travel with the code.
execFileSync('zip', ['-j', out, `${root}LICENSE`], { stdio: 'inherit' });
console.log(out);
