const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ channel: 'chrome', headless: false, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-blink-features=AutomationControlled', '--window-size=1440,900'] });
  const ctx = await b.newContext({ viewport: { width: 1400, height: 900 }, locale: 'en-US' });
  await ctx.addInitScript(() => { try { Object.defineProperty(navigator, 'webdriver', { get: () => false }); } catch (e) {} });
  const p = await ctx.newPage();
  const r = await p.goto('https://github.com/signup', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(e => { console.log('PROBE gotoerr', e.message); return null; });
  console.log('PROBE status', r && r.status());
  for (let i = 0; i < 10; i++) {
    await p.waitForTimeout(2500);
    const s = await p.evaluate(() => ({ u: location.href.slice(0, 60), t: document.title.slice(0, 40), txt: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 160), ins: [...document.querySelectorAll('input')].filter(e => e.offsetWidth).map(e => e.name || e.id || e.type) })).catch(e => ({ err: String(e).slice(0, 80) }));
    const fr = p.frames().map(f => f.url().slice(0, 70));
    console.log('PROBE t' + (i * 2.5), JSON.stringify(s), JSON.stringify(fr));
    if (s.ins && s.ins.length) break;
  }
  await p.screenshot({ path: 'probe.png' }).catch(() => {});
  await b.close();
})();
