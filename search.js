'use strict';
// Google Search Console (search.google.com) through the same signed-in Chrome profile as Play Console / AdMob / AdSense.
// "Request indexing" exists only in the web UI (the Indexing API is limited to job/livestream pages), so the UI is driven headless.
//
//   search sites                       properties in this account (Domain or URL-prefix)
//   search inspect <url>               index status, last crawl, canonical and sitemaps of one URL
//   search request-index <url>         press "Request indexing" for one URL (Google allows ~10-12 per day);
//                                      Google answers "Something went wrong" to headless Chrome, so run it --headed
//                                      (run.sh does this, with xvfb-run when there is no display)
//   search sitemaps <domain|url>       submitted sitemaps with status and discovered pages
//   search sitemap-add <sitemap-url>   submit a sitemap (also re-submits one that "Couldn't fetch")
// <domain|url> picks the matching property: the longest URL-prefix property that contains it, else the Domain property.

module.exports = ({ log, die, DRY }) => {
  const SC = 'https://search.google.com/search-console';
  const lines = async page => (await page.evaluate(() => document.body.innerText)).split('\n').map(s => s.trim()).filter(s => /[\p{L}\p{N}]/u.test(s)); // drops lines of only invisible chars
  const btn = (page, re) => page.locator('[role=button]:visible, button:visible').filter({ hasText: re });

  // selectors match English text: force the English UI whatever the account language is (e.g. Indonesian)
  async function go(page, path, resource) {
    const u = new URL(SC + path); u.searchParams.set('hl', 'en');
    if (resource) u.searchParams.set('resource_id', resource);
    await page.goto(u.toString(), { waitUntil: 'domcontentloaded' });
    if (/accounts\.google\.com/.test(page.url())) die('session expired: run "gpc-cli login" again', 3);
  }
  async function waitText(page, re, ms = 60000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { const t = await page.evaluate(() => document.body.innerText); if (re.test(t)) return t; await page.waitForTimeout(1000); }
    throw new Error('timed out waiting for ' + re + ' on ' + page.url());
  }

  // ---------------------------------------------------------------- properties
  async function sites(page) {
    await go(page, '');
    if (/\/search-console\/welcome/.test(page.url())) return [];
    const pick = page.getByRole('button', { name: 'Search property' });
    await pick.waitFor({ timeout: 45000 });
    await pick.click();
    await page.waitForTimeout(1500);
    const opts = await page.evaluate(() => [...document.querySelectorAll('[role=option]')].map(e => e.innerText.trim()));
    await page.keyboard.press('Escape').catch(() => {});
    const out = [];
    for (const o of opts) {
      const [name, kind] = o.split('\n').map(s => s.trim());
      if (!name || /Add property/i.test(o)) continue;
      const domain = /Domain property/i.test(kind || '');
      out.push({ property: name, type: domain ? 'domain' : 'url-prefix', resource: domain ? `sc-domain:${name}` : name, note: domain ? '' : (kind || '') });
    }
    return out;
  }

  // property that covers a domain or URL
  async function resourceFor(page, target) {
    const url = /^https?:\/\//.test(target) ? target : `https://${target}/`;
    const host = new URL(url).hostname.replace(/^www\./, '');
    const all = await sites(page);
    const prefix = all.filter(s => s.type === 'url-prefix' && url.startsWith(s.property)).sort((a, b) => b.property.length - a.property.length)[0];
    const dom = all.find(s => s.type === 'domain' && (host === s.property || host.endsWith('.' + s.property)));
    const r = prefix || dom;
    if (!r) die(`no Search Console property covers ${target} (have: ${all.map(s => s.property).join(', ') || 'none'})`);
    return { url, resource: r.resource };
  }

  // ---------------------------------------------------------------- URL inspection
  async function openInspection(page, target) {
    const { url, resource } = await resourceFor(page, target);
    await go(page, '', resource);
    const box = page.getByRole('combobox', { name: /Inspect any URL/ });
    await box.fill(url); await box.press('Enter');
    await waitText(page, /URL is on Google|URL is not on Google|URL is unknown|Page is not indexed|Page is indexed|not in property/, 90000);
    await page.waitForTimeout(1500);
    return { url, resource };
  }

  async function inspect(page, target) {
    const { url } = await openInspection(page, target);
    // indexed URLs show the "Page indexing" details collapsed
    const closed = page.locator('[aria-expanded=false]').filter({ hasText: 'Page indexing' });
    if (await closed.count()) { await closed.first().click().catch(() => {}); await page.waitForTimeout(1500); }
    // only the inspection panel: the side menu also has "Sitemaps"
    const all = await lines(page), l = all.slice(all.indexOf('URL Inspection'));
    const after = k => { const i = l.findIndex(x => x.startsWith(k)); return i < 0 ? '' : l[i + 1] || ''; };
    const r = {
      url,
      verdict: l.find(x => /^URL is (on|not on) Google/.test(x)) || '',
      indexing: (l.find(x => /^Page is (not )?indexed/.test(x)) || ''),
      lastCrawl: after('Last crawl'), crawledAs: after('Crawled as'), crawlAllowed: after('Crawl allowed?'), pageFetch: after('Page fetch'),
      indexingAllowed: l[l.indexOf('Indexing allowed?') + 1] === 'info' ? l[l.indexOf('Indexing allowed?') + 2] : after('Indexing allowed?'),
      userCanonical: after('User-declared canonical'), googleCanonical: after('Google-selected canonical'),
      sitemaps: after('Sitemaps'), referringPage: after('Referring page'),
    };
    log(`  ${r.verdict}${r.indexing ? ' · ' + r.indexing : ''}`);
    for (const [k, v] of [['last crawl', r.lastCrawl], ['crawled as', r.crawledAs], ['crawl allowed', r.crawlAllowed], ['page fetch', r.pageFetch],
      ['indexing allowed', r.indexingAllowed], ['user canonical', r.userCanonical], ['google canonical', r.googleCanonical], ['sitemaps', r.sitemaps], ['referring page', r.referringPage]])
      log(`  ${k.padEnd(17)} ${v}`);
    return r;
  }

  async function requestIndex(page, target) {
    const { url } = await openInspection(page, target);
    if (DRY) { log(`  would press Request indexing for ${url}`); return null; }
    await page.getByText(/^\s*Request indexing\s*$/i).filter({ visible: true }).first().click(); // a plain text link, not a button
    // Google first runs a live test (about 1-2 minutes), then confirms or reports the daily quota
    const t = await waitText(page, /Indexing requested|Quota exceeded|Indexing request rejected|Something went wrong/i, 300000);
    const okBtn = btn(page, /^\s*(Got it|Dismiss|OK)\s*$/i);
    if (await okBtn.count()) await okBtn.first().click().catch(() => {});
    if (/Indexing requested/i.test(t)) { log(`  ✓ indexing requested for ${url}`); return { url, requested: true }; }
    // "Something went wrong / try again later" is Google refusing the request: always for headless Chrome, and now and
    // then for a visible one too (temporary on Google's side), so the hint names both
    const why = /Quota exceeded/i.test(t) ? 'daily quota exceeded, try again tomorrow'
      : (t.split('\n').find(x => /rejected|went wrong/i.test(x)) || 'request failed') + ' (Google refused it: headless Chrome always is, use --headed / run.sh; if it already was headed, Google is limiting requests for now: try again in a few hours)';
    throw new Error(`${url}: ${why}`);
  }

  // ---------------------------------------------------------------- sitemaps
  async function sitemaps(page, target) {
    const { resource } = await resourceFor(page, target);
    await go(page, '/sitemaps', resource);
    await waitText(page, /Submitted sitemaps/);
    await page.waitForTimeout(2000);
    // table rows: sitemap, type, submitted, last read, status, discovered pages, discovered videos
    const rows = await page.evaluate(() => [...document.querySelectorAll('tr')].map(tr => [...tr.querySelectorAll('td')].map(td => td.innerText.trim())).filter(c => c.length >= 6 && /^https?:/.test(c[0])));
    return rows.map(c => ({ sitemap: c[0], type: c[1], submitted: c[2], lastRead: c[3], status: c[4], pages: c[5], videos: c[6] || '' }));
  }

  async function sitemapAdd(page, sitemap) {
    if (!/^https?:\/\//.test(sitemap || '')) die('usage: search sitemap-add <full sitemap url>');
    const { resource } = await resourceFor(page, sitemap);
    await go(page, '/sitemaps', resource);
    await waitText(page, /Add a new sitemap/);
    if (DRY) { log(`  would submit ${sitemap}`); return null; }
    const box = page.getByRole('textbox').filter({ visible: true }).first();
    // Domain properties take the full URL; URL-prefix properties prefill the prefix and take only the path
    const pre = resource.startsWith('sc-domain:') ? '' : resource;
    await box.fill(pre && sitemap.startsWith(pre) ? sitemap.slice(pre.length) : sitemap);
    await btn(page, /^\s*Submit\s*$/i).first().click();
    // only dialog texts: the sitemap table itself often says "Couldn't fetch"
    const t = await waitText(page, /Sitemap submitted successfully|Invalid sitemap address|Something went wrong/i, 60000);
    const okBtn = btn(page, /^\s*(Got it|OK|Dismiss)\s*$/i);
    if (await okBtn.count()) await okBtn.first().click().catch(() => {});
    if (!/submitted successfully/i.test(t)) throw new Error(`${sitemap}: ${t.split('\n').find(x => /Invalid|went wrong/i.test(x))}`);
    log(`  ✓ submitted ${sitemap}`);
    return { sitemap, submitted: true };
  }

  return async (sub, args, { page }) => {
    const t = args.key;
    if (sub === 'sites') {
      const s = await sites(page);
      for (const x of s) log(`  ${x.property.padEnd(40)} ${x.type}${x.note ? '  ' + x.note : ''}`);
      if (!s.length) log('  (no properties)');
      return s;
    }
    if (!t && ['inspect', 'request-index', 'sitemaps', 'sitemap-add'].includes(sub)) die(`usage: search ${sub} <${sub === 'sitemaps' ? 'domain|url' : 'url'}>`);
    if (sub === 'inspect') return inspect(page, t);
    if (sub === 'request-index') return requestIndex(page, t);
    if (sub === 'sitemaps') {
      const s = await sitemaps(page, t);
      for (const x of s) log(`  ${x.sitemap.padEnd(48)} ${String(x.status).padEnd(14)} submitted ${x.submitted}  read ${x.lastRead || '-'}  pages ${x.pages}`);
      if (!s.length) log('  (no sitemaps submitted)');
      return s;
    }
    if (sub === 'sitemap-add') return sitemapAdd(page, t);
    die('usage: search <sites|inspect|request-index|sitemaps|sitemap-add> ... (gpc-cli help)');
  };
};
