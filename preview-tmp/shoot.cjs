const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
(async () => {
  const out = path.join(__dirname, 'shots');
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 924, height: 1832 }, deviceScaleFactor: 2 });
  page.on('pageerror', (e) => console.log(String(e)));
  page.on('requestfailed', (r) => console.log('missing', r.url()));
  await page.goto('file://' + path.join(__dirname, 'index.html'));
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(out, 'heimro-neu-alle.png') });
  const phones = await page.locator('.phone').all();
  for (const [i, n] of ['1-home', '2-raum', '3-wand', '4-dokumente'].entries()) await phones[i].screenshot({ path: path.join(out, `heimro-neu-${n}.png`) });
  await browser.close();
  console.log('ok');
})();
