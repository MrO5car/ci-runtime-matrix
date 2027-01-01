// macOS runner: DataDome slider diagnose+solve. Prints DDPROBE lines incl. state and small screenshot b64.
const fs = require('fs');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function rand(a, b) { return a + Math.random() * (b - a); }
async function frameStates(page) {
  const out = [];
  for (const f of page.frames()) {
    try {
      const s = await f.evaluate(() => {
        const q = sel => !!document.querySelector(sel);
        const sl = document.querySelector('.slider');
        const r = sl && sl.offsetWidth ? sl.getBoundingClientRect() : null;
        return { url: location.href.slice(0, 120), text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 200), slider: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null, puzzleBtn: q('#captcha__puzzle__button'), humanAuth: q('#show-human-auth'), audioBtn: q('#captcha__audio__button'), ddv1: q('#ddv1-captcha-container'), children: document.querySelectorAll('iframe').length };
      });
      out.push(s);
    } catch (e) { out.push({ url: f.url().slice(0, 80), err: String(e.message).slice(0, 60) }); }
  }
  return out;
}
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
    if (/captcha-delivery\/captcha\/check|github\.com\/signup/.test(u)) {
      let b = ''; try { b = (await r.text()).slice(0, 400); } catch (e) {}
      console.log('DDPROBE NET', r.status(), r.request().method(), u.slice(0, 100), '|', b.replace(/\s+/g, ' ').slice(0, 160));
    }
  });
  const r0 = await page.goto('https://github.com/signup', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(e => null);
  console.log('DDPROBE first status', r0 && r0.status());
  await sleep(4000);
  console.log('DDPROBE state0', JSON.stringify(await frameStates(page)).slice(0, 1200));
  // click show-human-auth once, from whichever frame has it
  for (const f of page.frames()) {
    try { const b = f.locator('#show-human-auth'); if (await b.count() && await b.isVisible()) { console.log('DDPROBE clicking human-auth in', f.url().slice(0, 60)); await b.click({ timeout: 3000 }).catch(e => console.log('DDPROBE clickerr', String(e.message).slice(0, 80))); break; } } catch (e) {}
  }
  await sleep(3500);
  console.log('DDPROBE state1', JSON.stringify(await frameStates(page)).slice(0, 1500));
  // find slider in any frame
  let sl = null, slFrame = null;
  for (let i = 0; i < 30 && !sl; i++) {
    for (const f of page.frames()) {
      try { const info = await f.evaluate(() => { const s = document.querySelector('.slider'), t = document.querySelector('.sliderTarget'); if (!s || !s.offsetWidth) return null; const r = s.getBoundingClientRect(), tr = t ? t.getBoundingClientRect() : null; return { x: r.x, y: r.y, w: r.width, h: r.height, tb: tr ? { x: tr.x, w: tr.width } : null }; }); if (info) { sl = info; slFrame = f.url().slice(0, 80); break; } } catch (e) {}
    }
    if (!sl) await sleep(700);
  }
  if (!sl) {
    try { const b = await page.screenshot({ type: 'jpeg', quality: 45 }); console.log('DDPROBE SHOT_JPG_B64', b.toString('base64')); } catch (e) {}
    console.log('DDPROBE no slider after reveal'); await browser.close(); process.exit(0);
  }
  console.log('DDPROBE slider', JSON.stringify(sl), 'frame', slFrame);
  const y0 = sl.y + sl.h / 2, x0 = sl.x + sl.w / 2, endX = sl.tb ? sl.tb.x + sl.tb.w / 2 : sl.x + 250;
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
      const ins = await page.evaluate(() => [...document.querySelectorAll('input')].filter(e => e.offsetWidth).map(e => e.name || e.id || e.type).slice(0, 8));
      const st = await frameStates(page);
      console.log('DDPROBE t' + k, 'inputs=' + JSON.stringify(ins), JSON.stringify(st.map(x => ({ u: (x.url || '').slice(0, 45), t: (x.text || '').slice(0, 70), s: !!x.slider }))));
      if (ins.length) break;
    } catch (e) { console.log('DDPROBE t' + k, 'nav', String(e.message).slice(0, 50)); }
  }
  try { const b = await page.screenshot({ type: 'jpeg', quality: 45 }); console.log('DDPROBE SHOT2_JPG_B64', b.toString('base64')); } catch (e) {}
  await browser.close();
})();
