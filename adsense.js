'use strict';
// AdSense for websites (adsense.google.com) through the same signed-in Chrome profile as Play Console / AdMob.
// The AdSense Management API cannot add sites, verify them or create ad units, so the web UI is driven headless.
//
//   adsense sites                         sites with approval status, ads.txt status, Auto ads
//   adsense check <domain>                public checks without the browser: AdSense code on the homepage,
//                                         ads.txt line, access for Googlebot / Mediapartners-Google
//   adsense add-site <domain>             add a site to the account
//   adsense verify <domain> [--method code|meta|ads-txt]
//                                         pick the verification method (default code), tick "I've placed the code"
//                                         and press Verify (runs check first; meta = <meta name="google-adsense-account">)
//   adsense request-review <domain>       send the site for review
//   adsense auto-optimize <domain> on|off Auto optimize (Google's ad format experiments) for one site
//   adsense units                         existing ad units (name, slot id, type)
//   adsense create-unit --name n [--type display|in-article|multiplex] [--out file.html]
//                                         create an ad unit and print the <ins> snippet with its data-ad-slot
const fs = require('fs');
const https = require('https');

const METHODS = { code: 'AdSense code snippet', meta: 'Meta tag', 'ads-txt': 'Ads.txt snippet' };
const TYPES = { display: 'Display ads', 'in-article': 'In-article ads', multiplex: 'Multiplex ads' };

module.exports = ({ log, die, DRY }) => {
  let PUB = null, BASE = null;
  const lines = async page => (await page.evaluate(() => document.body.innerText)).split('\n').map(s => s.trim()).filter(Boolean).filter(l => !/^[a-z_]+$/.test(l));
  const clean = d => String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
  const btn = (page, re) => page.locator('button:visible, material-button:visible, [role=button]:visible').filter({ hasText: re });

  // selectors match English text: force the English UI whatever the account language is (e.g. Indonesian)
  const en = url => { const u = new URL(url); u.searchParams.set('hl', 'en'); return u.toString(); };
  async function go(page, path) {
    if (!BASE) {
      await page.goto(en('https://adsense.google.com/adsense/u/0/'), { waitUntil: 'domcontentloaded' });
      for (let i = 0; i < 30 && !/pub-\d+/.test(page.url()); i++) {
        if (/accounts\.google\.com/.test(page.url())) die('session expired: run "gpc-cli login" again', 3);
        await page.waitForTimeout(1000);
      }
      PUB = (page.url().match(/pub-\d+/) || [])[0];
      if (!PUB) die('this Google account has no AdSense account (' + page.url() + ')');
      BASE = `https://adsense.google.com/adsense/u/0/${PUB}/`;
    }
    await page.goto(en(BASE + path), { waitUntil: 'domcontentloaded' });
    if (/accounts\.google\.com/.test(page.url())) die('session expired: run "gpc-cli login" again', 3);
  }
  async function waitText(page, re, ms = 60000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { const t = await page.evaluate(() => document.body.innerText); if (re.test(t)) return t; await page.waitForTimeout(1000); }
    throw new Error('timed out waiting for ' + re + ' on ' + page.url());
  }
  async function needWebProduct(page) {
    const l = await lines(page);
    if (!l.includes('Sites')) die('AdSense for websites is not active on this account: sign up once at adsense.google.com/adsense/signup (needs a reCAPTCHA, do it by hand)');
  }

  // ---------------------------------------------------------------- sites
  async function sites(page) {
    await go(page, 'sites/list');
    await waitText(page, /Show rows|Add your first site|New site/);
    await needWebProduct(page);
    const l = await lines(page);
    const i = l.indexOf('Action'), j = l.findIndex((x, k) => k > i && /^Go to page|^Show rows/.test(x));
    const rows = l.slice(i + 1, j < 0 ? undefined : j), out = [];
    for (let k = 0; k < rows.length; k++) {
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(rows[k])) continue;
      const [status, details, adsTxt, date, time] = rows.slice(k + 1, k + 6);
      out.push({ site: rows[k], status, details: details === '—' ? '' : details, adsTxt, updated: `${date} ${time || ''}`.trim() });
    }
    // Auto ads / auto optimise per site
    await go(page, 'myads/sites');
    await waitText(page, /Your sites|Search by site name/).catch(() => {});
    const m = await lines(page), a = m.indexOf('Actions');
    for (const s of out) { const k = m.indexOf(s.site, a); if (k > 0) { s.autoOptimise = m[k + 1]; s.autoAds = m[k + 2]; } }
    return out;
  }

  async function sitePage(page, domain) {
    await go(page, 'sites/detail/url=' + domain);
    await waitText(page, new RegExp(domain.replace(/\./g, '\\.')));
    await page.waitForTimeout(4000);
  }

  async function addSite(page, domain) {
    const list = await sites(page);
    if (list.find(s => s.site === domain)) { log(`  ${domain} is already in AdSense (${list.find(s => s.site === domain).status})`); return list.find(s => s.site === domain); }
    if (DRY) { log(`  would add ${domain}`); return null; }
    await go(page, 'sites/list'); await waitText(page, /New site/);
    await btn(page, /New site/).first().click(); await page.waitForTimeout(3000);
    await page.locator('input[aria-label="Website"]:visible').fill(domain);
    await btn(page, /^\s*(Save|Add site|Save and continue|Continue)\s*$/).first().click();
    await page.waitForTimeout(8000);
    const t = (await lines(page)).join(' | ');
    if (/recaptcha|not a robot/i.test(t)) die('AdSense asks for a reCAPTCHA: add the site by hand (Sites > New site)');
    log(`  ✓ ${domain} added`);
    return (await sites(page)).find(s => s.site === domain) || { site: domain };
  }

  // ---------------------------------------------------------------- public checks (no browser)
  function get(url, ua) {
    return new Promise(res => {
      const r = https.get(url, { headers: { 'User-Agent': ua }, timeout: 20000 }, x => {
        let b = ''; x.setEncoding('utf8'); x.on('data', d => { if (b.length < 2e6) b += d; }); x.on('end', () => res({ code: x.statusCode, body: b, csp: x.headers['content-security-policy'] || '' }));
      });
      r.on('error', e => res({ code: 0, body: '', err: e.message })); r.on('timeout', () => r.destroy(new Error('timeout')));
    });
  }
  async function check(domain, pub, method = 'code') {
    const id = (pub || PUB || '').replace(/^pub-/, '');
    const res = { domain, ok: true, items: [] };
    const add = (ok, what) => { res.items.push({ ok, what }); if (!ok) res.ok = false; log(`  ${ok ? '✓' : '✗'} ${what}`); };
    const UAS = { browser: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140 Safari/537.36', googlebot: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', adsense: 'Mediapartners-Google' };
    for (const [who, ua] of Object.entries(UAS)) {
      const r = await get(`https://${domain}/`, ua);
      const meta = new RegExp(`<meta[^>]+name="google-adsense-account"[^>]+content="ca-pub-${id || '\\d+'}"`, 'i');
      const tag = method === 'meta' ? meta.test(r.body) : id ? r.body.includes(`ca-pub-${id}`) && /adsbygoogle\.js/.test(r.body) : /adsbygoogle\.js\?client=ca-pub-\d+/.test(r.body);
      const what = method === 'meta' ? 'AdSense meta tag' : 'AdSense code';
      if (method !== 'ads-txt') add(r.code === 200 && tag, `homepage for ${who}: HTTP ${r.code || r.err}${r.code === 200 ? (tag ? `, ${what} present` : `, ${what} MISSING`) : ''}`);
      else add(r.code === 200, `homepage for ${who}: HTTP ${r.code || r.err}`);
      // the CSP must allow ad scripts only where the AdSense code itself runs
      if (who === 'browser' && r.csp && method === 'code') {
        const sp = (r.csp.match(/script-src[^;]*/) || [''])[0];
        add(/googlesyndication\.com/.test(sp) || /\*/.test(sp) || !/script-src/.test(r.csp), 'CSP script-src allows pagead2.googlesyndication.com');
        if (/frame-src|default-src/.test(r.csp)) add(/doubleclick\.net|googlesyndication|\*/.test((r.csp.match(/frame-src[^;]*/) || r.csp.match(/default-src[^;]*/))[0]), 'CSP allows Google ad iframes (frame-src)');
      }
    }
    const a = await get(`https://${domain}/ads.txt`, UAS.browser);
    const line = id ? new RegExp(`google\\.com,\\s*pub-${id},\\s*DIRECT,\\s*f08c47fec0942fa0`, 'i') : /google\.com,\s*pub-\d+,\s*DIRECT/i;
    add(a.code === 200 && line.test(a.body), `ads.txt: HTTP ${a.code || a.err}${a.code === 200 ? (line.test(a.body) ? ', Google line present' : ', Google line MISSING') : ''}`);
    return res;
  }

  // ---------------------------------------------------------------- verify / review
  async function verify(page, domain, method = 'code') {
    if (!METHODS[method]) die(`unknown --method ${method} (${Object.keys(METHODS).join(', ')})`);
    await go(page, 'home'); // resolves PUB for the check
    const c = await check(domain, PUB, method);
    if (!c.ok) die(`fix the problems above before verifying ${domain}`);
    await sitePage(page, domain);
    const l = await lines(page);
    if (!l.includes('Verify site ownership') || l.includes('Review requested') || !l.includes('Verify')) { log(`  ${domain}: ownership already verified`); return { domain, verified: true }; }
    if (DRY) { log(`  would verify ${domain} by ${METHODS[method]}`); return null; }
    await page.getByText(METHODS[method], { exact: true }).first().click();
    await page.waitForTimeout(1500);
    const box = page.locator('material-checkbox, [role=checkbox]').filter({ hasText: /I.ve placed the/ }).first();
    if (await box.count() && (await box.getAttribute('aria-checked')) !== 'true') await box.click();
    await btn(page, /^\s*Verify\s*$/).first().click();
    const t = await waitText(page, /site is verified|couldn.t verify|could not verify|unable to verify/i, 90000);
    if (!/site is verified/i.test(t)) die(`AdSense could not verify ${domain}: ${(t.match(/[^\n]*(couldn.t|could not|unable to) verify[^\n]*/i) || [''])[0]}`);
    const next = btn(page, /^\s*Next\s*$/); if (await next.count()) await next.first().click();
    log(`  ✓ ${domain} verified`);
    return { domain, verified: true };
  }
  async function requestReview(page, domain) {
    await sitePage(page, domain);
    const l = await lines(page);
    if (l.includes('Review requested')) { log(`  ${domain}: review already requested (${l[l.indexOf(domain) + 1] || ''})`); return { domain, requested: true }; }
    const rr = btn(page, /^\s*Request review\s*$/);
    if (!(await rr.count())) die(`${domain}: no "Request review" button (verify the site first)`);
    if (DRY) { log(`  would request review for ${domain}`); return null; }
    await rr.first().click();
    await waitText(page, /Review requested|Getting your site ready/i, 60000);
    log(`  ✓ review requested for ${domain}`);
    return { domain, requested: true };
  }

  // ---------------------------------------------------------------- per-site ad settings
  async function autoOptimize(page, domain, want) {
    if (!['on', 'off'].includes(want)) die('usage: adsense auto-optimize <domain> on|off');
    const before = (await sites(page)).find(s => s.site === domain);
    if (!before) die(`${domain} is not in AdSense (adsense sites)`);
    if (String(before.autoOptimise).toLowerCase() === want) { log(`  ${domain}: Auto optimize already ${want.toUpperCase()}`); return before; }
    if (DRY) { log(`  would turn Auto optimize ${want.toUpperCase()} for ${domain}`); return null; }
    await go(page, 'myads/sites/preview?url=' + encodeURIComponent(domain));
    await waitText(page, /Ad settings/);
    const gotIt = page.getByText('Got it', { exact: true });
    if (await gotIt.count()) await gotIt.first().click().catch(() => {});
    await page.getByRole('tab', { name: 'Auto optimize' }).first().click(); // the text itself is covered by a ripple
    const sw = page.getByRole('switch', { name: 'Auto optimize' }).first();
    await sw.waitFor({ timeout: 60000 });
    if ((await sw.getAttribute('aria-checked') === 'true') !== (want === 'on')) await sw.click();
    await btn(page, /^\s*Apply to site\s*$/).first().click();
    await page.waitForTimeout(6000);
    const after = (await sites(page)).find(s => s.site === domain);
    if (String(after && after.autoOptimise).toLowerCase() !== want) throw new Error(`Auto optimize for ${domain} is still ${after && after.autoOptimise} after saving`);
    log(`  ✓ ${domain}: Auto optimize ${want.toUpperCase()}`);
    return after;
  }

  // ---------------------------------------------------------------- ad units
  async function units(page) {
    await go(page, 'myads/units');
    await waitText(page, /Existing ad units|Create new ad unit/);
    await needWebProduct(page);
    const l = await lines(page), i = l.indexOf('Existing ad units');
    const rows = l.slice(i + 1), out = [];
    for (let k = 0; k < rows.length; k++) {
      const m = rows[k].match(/^(\d{8,12})$/);
      if (m) out.push({ name: rows[k - 1], slot: m[1], type: rows[k + 1] || '' });
    }
    if (!out.length && rows[0] && /Create an ad unit/.test(rows[0])) log('  (no ad units yet)');
    return out;
  }
  async function createUnit(page, { name, type = 'display', out }) {
    if (!name) die('usage: adsense create-unit --name <name> [--type display|in-article|multiplex] [--out file.html]');
    if (!TYPES[type]) die(`unknown type ${type} (${Object.keys(TYPES).join(', ')}; In-feed needs a page scan, create it by hand)`);
    const have = (await units(page)).find(u => u.name === name);
    let slot = have && have.slot;
    if (have) log(`  ${name} already exists (slot ${slot})`);
    else if (DRY) { log(`  would create ${TYPES[type]} unit "${name}"`); return null; }
    else {
      await go(page, 'myads/units'); await waitText(page, /Create new ad unit/);
      await page.getByText(TYPES[type], { exact: true }).first().click();
      const name_ = page.locator('input[aria-label="Ad unit name"]:visible');
      await name_.waitFor({ timeout: 60000 }); await name_.fill(name);
      await btn(page, /^\s*Create( display ad| ad unit)?\s*$/).last().click();
      const t = await waitText(page, /data-ad-slot="\d+"|data-ad-slot|Copy code/i, 90000).catch(() => '');
      slot = (await page.evaluate(() => { const m = (document.body.innerText + [...document.querySelectorAll('pre,code,textarea')].map(e => e.innerText || e.value).join('\n')).match(/data-ad-slot="(\d+)"/); return m && m[1]; })) || (t.match(/data-ad-slot="(\d+)"/) || [])[1];
      if (!slot) { const u = (await units(page)).find(x => x.name === name); slot = u && u.slot; }
      if (!slot) throw new Error(`created "${name}" but could not read its slot id (check AdSense > Ads > By ad unit)`);
      log(`  ✓ created ${TYPES[type]} unit "${name}" slot ${slot}`);
    }
    const pub = PUB.replace(/^pub-/, 'ca-pub-');
    const layout = type === 'in-article' ? '\n     data-ad-layout="in-article"\n     data-ad-format="fluid"' : type === 'multiplex' ? '\n     data-ad-format="autorelaxed"' : '\n     data-ad-format="auto"\n     data-full-width-responsive="true"';
    const snippet = `<!-- ${name} -->\n<ins class="adsbygoogle"\n     style="display:block${type === 'in-article' ? '; text-align:center;' : ''}"\n     data-ad-client="${pub}"\n     data-ad-slot="${slot}"${layout}></ins>\n<script>(adsbygoogle = window.adsbygoogle || []).push({});</script>\n`;
    log('\n' + snippet);
    if (out) { fs.writeFileSync(out, snippet); log(`written to ${out}`); }
    return { name, slot, type, client: pub, snippet };
  }

  return async (sub, args, { page }) => {
    const d = clean(args.key);
    if (sub === 'sites') {
      const s = await sites(page);
      for (const x of s) log(`  ${x.site.padEnd(28)} ${String(x.status).padEnd(16)} ads.txt=${x.adsTxt || '?'}  autoAds=${x.autoAds || '?'}${x.details ? '  ' + x.details : ''}`);
      if (!s.length) log('  (no sites)');
      return s;
    }
    if (sub === 'check') { if (!d) die('usage: adsense check <domain> [--method code|meta|ads-txt]'); return check(d, args.pub, args.method || 'code'); }
    if (!d && ['add-site', 'verify', 'request-review'].includes(sub)) die(`usage: adsense ${sub} <domain>`);
    if (sub === 'add-site') return addSite(page, d);
    if (sub === 'verify') return verify(page, d, args.method || 'code');
    if (sub === 'request-review') return requestReview(page, d);
    if (sub === 'auto-optimize') { if (!d) die('usage: adsense auto-optimize <domain> on|off'); return autoOptimize(page, d, String(args.value || '').toLowerCase()); }
    if (sub === 'units') { const u = await units(page); for (const x of u) log(`  ${x.name.padEnd(32)} slot ${x.slot}  ${x.type}`); return u; }
    if (sub === 'create-unit') return createUnit(page, { name: args.name, type: args.type || 'display', out: args.out });
    die('usage: adsense <sites|check|add-site|verify|request-review|auto-optimize|units|create-unit> ... (gpc-cli help)');
  };
};
