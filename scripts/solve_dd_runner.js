// macOS runner: dataDome slider solve test + optional full signup handoff.
const fs = require('fs');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function rand(a, b) { return a + Math.random() * (b - a); }
(async () => {
  let playwright;
  try { playwright = require('playwright'); } catch (e) { playwright = require(require('child_process').execSync('npm root -g').toString().trim() + '/playwright'); }
  const { chromium } = playwright;
  const browser = await chromium.launch({ channel: 'chrome', headless: false, args: ['--no-sandbox', '--disable-blink-features=AutomationControlled', '--window-size=1440,900'] });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'en-US', timezoneId: 'America/New_York' });
  await ctx.addInitScript(() => { try { Object.defineProperty(navigator, 'webdriver', { get: () => false }); } catch (e) {} });
  const page = await ctx.newPage();
  page.on('response', async r => {
    const u = r.url();
    if (/captcha-delivery\/captcha\/check|github\.com\/signup|datadome/.test(u)) {
      let b = ''; try { b = (await r.text()).slice(0, 400); } catch (e) {}
      console.log('DDPROBE NET', r.status(), r.request().method(), u.slice(0, 110), '|', b.replace(/\s+/g, ' ').slice(0, 200));
    }
  });
  const r0 = await page.goto('https://github.com/signup', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(e => null);
  console.log('DDPROBE first status', r0 && r0.status(), 'ip?');
  let sl = null, revealed = 0;
  for (let i = 0; i < 45 && !sl; i++) {
    await sleep(800);
    for (const f of page.frames()) {
      try {
        const info = await f.evaluate(() => { const s = document.querySelector('.slider'), t = document.querySelector('.sliderTarget'); if (!s || !s.offsetWidth) return null; const r = s.getBoundingClientRect(), tr = t ? t.getBoundingClientRect() : null; return { x: r.x, y: r.y, w: r.width, h: r.height, tb: tr ? { x: tr.x, w: tr.width } : null }; });
        if (info) { sl = info; console.log('DDPROBE slider in frame', f.url().slice(0, 90)); break; }
        if (revealed === 0 && i >= 3) {
          const btn = f.locator('#show-human-auth');
          if (await btn.count() && await btn.isVisible()) { revealed++; console.log('DDPROBE click show-human-auth in', f.url().slice(0, 70)); await btn.click({ timeout: 3000 }).catch(() => {}); await sleep(2500); }
        }
      } catch (e) {}
    }
  }
  if (!sl) console.log('DDPROBE frame urls', JSON.stringify(page.frames().map(f => f.url().slice(0, 110))));
  if (!sl) { console.log('DDPROBE no slider; inputs:', await page.evaluate(() => [...document.querySelectorAll('input')].filter(e => e.offsetWidth).map(e => e.name || e.id || e.type))); await browser.close(); return; }
  console.log('DDPROBE slider', JSON.stringify(sl));
  const y0 = sl.y + sl.h / 2, x0 = sl.x + sl.w / 2, endX = sl.tb.x + sl.tb.w / 2;
  await page.mouse.move(x0 - rand(80, 140), y0 + rand(-20, 20), { steps: 12 });
  await sleep(rand(200, 420));
  await page.mouse.move(x0, y0, { steps: 5 });
  await sleep(120 + rand(0, 140));
  await page.mouse.down();
  await sleep(rand(50, 120));
  const T = rand(1300, 1900), t0 = Date.now(), dist = endX - x0;
  let i = 0;
  while (Date.now() - t0 < T) {
    i++; const t = Math.min(1, (Date.now() - t0) / T);
    const e = t < 0.2 ? 0.5 * (t / 0.2) * 0.1 : 0.1 + (t - 0.2) * 1.125;
    await page.mouse.move(x0 + Math.min(dist, dist * e + rand(-1, 1)), y0 + Math.sin(i * 0.7) * 1.2 + rand(-1.2, 1.2), { steps: 1 });
    await sleep(rand(8, 18));
  }
  await page.mouse.move(endX + rand(-2, 2), y0, { steps: 3 });
  await sleep(rand(150, 350));
  await page.mouse.up();
  console.log('DDPROBE drag done');
  for (let k = 0; k < 25; k++) {
    await sleep(1000);
    try {
      const st = await page.evaluate(() => ({ url: location.href, title: document.title, inputs: [...document.querySelectorAll('input')].filter(e => e.offsetWidth).map(e => e.name || e.id || e.type).slice(0, 8), text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 120) }));
      const fr = page.frames().map(f => f.url().slice(0, 60));
      console.log('DDPROBE t' + k, JSON.stringify(st).slice(0, 300), JSON.stringify(fr.filter(x => /captcha/.test(x)).slice(0, 1)));
      if (st.inputs && st.inputs.length) break;
    } catch (e) { console.log('DDPROBE t' + k, 'nav', String(e.message).slice(0, 60)); }
  }
  await page.screenshot({ path: 'dd_runner.png' }).catch(() => {});
  await browser.close();
})();
