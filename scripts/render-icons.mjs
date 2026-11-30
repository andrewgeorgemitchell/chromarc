// Renders extension/icons/icon.svg to the PNG sizes Chrome wants.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const iconsDir = fileURLToPath(new URL('../extension/icons/', import.meta.url));
const svg = await readFile(`${iconsDir}icon.svg`, 'utf8');
const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

const browser = await puppeteer.launch();
try {
  const page = await browser.newPage();
  for (const size of [16, 32, 48, 128]) {
    await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}</style><img src="${src}" width="${size}" height="${size}">`,
    );
    await page.waitForFunction(() => document.querySelector('img').complete);
    await page.screenshot({ path: `${iconsDir}icon-${size}.png`, omitBackground: true });
    console.log(`icon-${size}.png`);
  }
} finally {
  await browser.close();
}
