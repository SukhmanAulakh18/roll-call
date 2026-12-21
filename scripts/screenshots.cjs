// make screenshots: captures the README and docs screenshots from a running stack (make demo or make stack + ui build),
// in light and dark. Usage: node scripts/screenshots.cjs [baseUrl]. Output: docs/assets/screenshots/<name>-<theme>.png
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('../ui/node_modules/playwright-core')); }
const fs = require('node:fs');
const path = require('node:path');

const BASE = process.argv[2] || 'http://127.0.0.1:7100/';
const OUT = path.resolve('docs/assets/screenshots');
const PAGES = [
  ['story', '#/'], ['control-room', '#/control'], ['workspace', '#/workspace/invoice-recon'], ['spend', '#/money'],
  ['registry', '#/registry'], ['admission', '#/admission'], ['engineering', '#/engineering'],
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await fetch(new URL('/v1/reset', BASE), { method: 'POST' }).catch(() => {});
  const exe = process.env.CHROME_PATH;   // optional: point at an installed Chromium when Playwright's own download is missing
  const b = await chromium.launch(exe ? { executablePath: exe } : {});
  for (const theme of ['light', 'dark']) {
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await ctx.addInitScript((t) => { try { localStorage.setItem('rc.theme', JSON.stringify(t)); localStorage.setItem('rc.lens', JSON.stringify('exec')); } catch {} }, theme);
    const p = await ctx.newPage();
    for (const [name, hash] of PAGES) {
      await p.goto(new URL(hash, BASE).href);
      await p.reload();
      await p.waitForTimeout(name === 'story' ? 3000 : 7000);   // let the live stream fill charts and tables
      await p.screenshot({ path: path.join(OUT, `${name}-${theme}.png`) });
      console.log('wrote', `${name}-${theme}.png`);
    }
    await ctx.close();
  }
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
