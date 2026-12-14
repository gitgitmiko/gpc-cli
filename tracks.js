// gpc-cli track-setup: countries/regions and testers of a track (not in the Publishing API for new apps).
//
//   gpc-cli track-setup <pkg> --track internal|alpha|beta|production|"<closed track name>"
//                       [--countries all|ID,US,...] [--testers "list a,list b"] [--dry-run]
//
// internal -> Internal testing, beta -> Open testing, alpha -> Closed testing "Alpha" (or any closed track by name).
// --countries names are Play Console country names or ISO codes for a few common ones (ID, US, GB, MY, SG, IN).
'use strict';
const path = require('path');
const ISO = { ID: 'Indonesia', US: 'United States', GB: 'United Kingdom', MY: 'Malaysia', SG: 'Singapore', IN: 'India', PH: 'Philippines', TH: 'Thailand', VN: 'Vietnam', AU: 'Australia', CA: 'Canada', DE: 'Germany', FR: 'France', JP: 'Japan', BR: 'Brazil' };

module.exports = function (h) {
  const { log, DRY, CONF_DIR, goto } = h;
  const checked = async l => (await l.getAttribute('aria-checked')) === 'true';
  const visibleBtn = (page, re) => page.locator('button:visible, [role="button"]:visible').filter({ hasText: re });
  async function settle(page, re) {
    await page.waitForFunction(r => new RegExp(r).test(document.body.innerText) && !/Loading Google Play Console/.test(document.querySelector('main')?.innerText || ''), re.source, { timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(2500);
  }
  async function trackUrl(page, base, track) {
    const t = track.toLowerCase();
    if (t === 'internal') return `${base}/tracks/internal-testing`;
    if (t === 'beta' || t === 'open') return `${base}/tracks/open-testing`;
    if (t === 'production') return `${base}/tracks/production`;
    const name = t === 'alpha' ? 'Alpha' : track;
    await goto(page, `${base}/closed-testing`); await settle(page, /Active tracks|Create track/);
    const row = page.locator('div, section').filter({ hasText: new RegExp(`Closed testing - ${name}\\b`, 'i') }).filter({ has: page.getByText(/^\s*Manage track\s*$/) }).last();
    if (!(await row.count())) throw new Error(`closed testing track "${name}" not found`);
    await row.getByText(/^\s*Manage track\s*$/).first().click();
    await page.waitForURL(/\/tracks\/\d+/, { timeout: 30000 });
    return page.url().split('?')[0];
  }
  async function tab(page, name) { await page.getByRole('tab', { name }).click(); await page.waitForTimeout(2500); }
  async function saveBottom(page, what) {
    if (DRY) { const f = path.join(CONF_DIR, `track-${what}.png`); await page.screenshot({ path: f }); log(`    (dry run) not saved, preview ${f}`); return; }
    const b = visibleBtn(page, /^\s*Save\s*$/).last();
    if (await b.isDisabled().catch(() => false)) { log('    nothing to save'); return; }
    await b.click(); await page.waitForTimeout(1500);
    const dlg = page.locator('[role="dialog"]:visible').locator('button:not([disabled]), [role="button"]').filter({ hasText: /^\s*(Save|Confirm|Add|OK)\s*$/ });
    if (await dlg.first().waitFor({ timeout: 4000 }).then(() => true).catch(() => false)) await dlg.first().click({ timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(3000);
    log('    ✓ saved');
  }

  async function countries(page, url, spec) {
    await goto(page, url + '?tab=countryAvailability'); await settle(page, /Countries\s*\/\s*regions/);
    const cur = await page.evaluate(() => (document.body.innerText.match(/All countries\s*\/\s*regions \((\d+)\)/) || [])[1]);
    const synced = await page.evaluate(() => (document.body.innerText.match(/Synced with production[^\n]*/) || [])[0]);
    if (synced && (spec === 'all' || spec === 'sync')) { log('    ✓ ' + synced.replace(/\s+/g, ' ').trim()); return; }
    if (spec === 'sync') {
      // testing tracks: follow the production countries/regions
      const sync = visibleBtn(page, /^\s*Add and sync countries\s*\/\s*regions\s*$/).first();
      if (!(await sync.count())) { log('    already synced with production or not a testing track'); return; }
      if (DRY) { log('    (dry run) would sync with production'); return; }
      await sync.click(); await page.waitForTimeout(2000);
      const ok = page.locator('[role="dialog"]:visible').locator('button, [role="button"]').filter({ hasText: /sync|Add|Confirm|Save/i }).last();
      if (await ok.count()) await ok.click(); await page.waitForTimeout(3000);
      const after = await page.evaluate(() => (document.body.innerText.match(/All countries\s*\/\s*regions \((\d+)\)/) || [])[1]);
      log(`    ✓ synced with production${after ? ` (${after} countries/regions)` : ''}`);
      return;
    }
    const add = visibleBtn(page, /^\s*(Add countries\s*\/\s*regions|Edit countries\s*\/\s*regions)\s*$/).first();
    if (await add.count() && !(await add.isDisabled())) {
      await add.click(); await page.waitForTimeout(2000);
      // testing tracks ask first whether to stop syncing with production
      const go = page.locator('[role="dialog"]:visible').locator('button, [role="button"]').filter({ hasText: /^\s*Add countries\s*\/\s*regions\s*$/ });
      if (await go.count()) { await go.first().click(); await page.waitForTimeout(2500); }
    }
    await page.locator('mat-checkbox[aria-label="Select all rows"]').waitFor({ timeout: 30000 });
    const rows = page.locator('mat-checkbox[aria-label]:not([aria-label="Select all rows"])');
    const total = await rows.count();
    if (spec === 'all') {
      const all = page.locator('mat-checkbox[aria-label="Select all rows"]');
      if (!(await checked(all))) await all.click();
      await page.waitForTimeout(800);
      const n = await page.locator('mat-checkbox[aria-checked="true"]:not([aria-label="Select all rows"])').count();
      if (n < total) throw new Error(`only ${n} of ${total} countries got selected`);
      log(`    all ${total} countries/regions${cur ? ` (was ${cur})` : ''}`);
    } else {
      const want = spec.split(',').map(s => s.trim()).map(s => ISO[s.toUpperCase()] || s);
      for (const c of want) {
        const r = page.locator(`mat-checkbox[aria-label="${c}"]`);
        if (!(await r.count())) throw new Error(`country "${c}" not in the list`);
        if (!(await checked(r))) await r.click();
      }
      log(`    ${want.join(', ')}`);
    }
    await saveBottom(page, 'countries');
  }

  async function testers(page, url, lists) {
    await goto(page, url); await settle(page, /Testers/);
    await tab(page, 'Testers');
    const names = lists.split(',').map(s => s.trim()).filter(Boolean);
    const avail = await page.evaluate(() => [...document.querySelectorAll('mat-checkbox[aria-label]')].map(e => e.getAttribute('aria-label')).filter(n => n !== 'Select all rows'));
    if (!avail.length) throw new Error('no e-mail lists on this track; create one in the Console (Testers tab -> Create email list)');
    for (const n of names) {
      if (!avail.includes(n)) throw new Error(`e-mail list "${n}" not found; available: ${avail.join(', ')}`);
      const c = page.locator(`mat-checkbox[aria-label="${n}"]`);
      if (!(await checked(c))) await c.click();
      if (!(await checked(c))) throw new Error('could not tick e-mail list ' + n);
    }
    log(`    e-mail lists: ${names.join(', ')}`);
    await saveBottom(page, 'testers');
  }

  // confirm a draft release (e.g. one uploaded with --status draft): Edit release -> notes -> Next -> check -> Save.
  // Saved changes land in Publishing overview; "gpc-cli send-review" then sends them to Google.
  async function rollout(pkg, { page, base, track, notes }) {
    log(`  ${track}`);
    const url = await trackUrl(page, base, track);
    await goto(page, url); await settle(page, /Track summary|Create new release/);
    await page.evaluate(() => { const t = [...document.querySelectorAll('[role=tab]')].find(e => /^\s*Releases\s*$/.test(e.innerText)); if (t) t.click(); });
    await page.waitForTimeout(4000);
    const edit = visibleBtn(page, /^\s*Edit release\s*$/);
    if (!(await edit.count())) { log('    no draft release to confirm (already saved or nothing uploaded)'); return 'none'; }
    await edit.first().click();
    await page.waitForFunction(() => /Release name/.test(document.body.innerText), null, { timeout: 90000 }); await page.waitForTimeout(3000);
    const ta = page.locator('textarea[aria-label="Release notes"]:visible').first();
    if (notes && Object.keys(notes).length && await ta.count()) {
      const cur = await ta.inputValue();
      const langs = [...cur.matchAll(/<([A-Za-z-]+)>/g)].map(m => m[1]);
      const pick = l => notes[l] || notes[l.split('-')[0]] || notes[Object.keys(notes).find(k => k.split('-')[0] === l.split('-')[0])] || notes['en-GB'] || Object.values(notes)[0];
      const body = (langs.length ? langs : Object.keys(notes)).map(l => `<${l}>\n${pick(l).trim()}\n</${l}>`).join('\n');
      await ta.fill(body); await ta.press('Tab').catch(() => {});
      log(`    release notes: ${(langs.length ? langs : Object.keys(notes)).join(', ')}`);
    }
    await visibleBtn(page, /^\s*Next\s*$/).last().click();
    await page.waitForURL(/\/review/, { timeout: 90000 });
    await page.waitForFunction(() => /Errors, warnings and messages|Release delivery|If you save/.test(document.body.innerText), null, { timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(3000);
    const more = visibleBtn(page, /Show more/); if (await more.count()) { await more.first().click().catch(() => {}); await page.waitForTimeout(1500); }
    const t = await page.evaluate(() => document.body.innerText);
    const issues = (t.match(/Errors, warnings and messages([\s\S]*?)(Release delivery|New app bundles)/) || [])[1] || '';
    const lines = issues.split('\n').map(x => x.trim()).filter(x => x && !/^(warning|Warning|error|info|expand_more|expand_less|Show more|Show less|Learn more)$/.test(x));
    if (lines.length) log('    ' + lines.slice(0, 12).join('\n    '));
    if (/\d+ Errors?\b/.test(issues)) throw new Error(`${track}: release has errors, fix them first`);
    if (DRY) { const f = path.join(CONF_DIR, `rollout-${track}.png`); await page.screenshot({ path: f, fullPage: true }); log(`    (dry run) not saved, preview ${f}`); return 'dry'; }
    const save = visibleBtn(page, /^\s*(Save|Save and publish|Start roll-out to [A-Za-z ]+|Start rollout to [A-Za-z ]+)\s*$/).last();
    await save.click();
    const ok = await page.waitForFunction(() => /Your change has been saved|Changes saved|Go to Publishing overview/i.test(document.body.innerText), null, { timeout: 60000 }).then(() => true).catch(() => false);
    if (!ok) throw new Error(`${track}: no "saved" confirmation after Save (${page.url()})`);
    const notNow = page.locator('[role="dialog"]:visible').locator('button, [role="button"]').filter({ hasText: /^\s*Not now\s*$/ });
    if (await notNow.count()) await notNow.first().click().catch(() => {});
    log('    ✓ saved (now in Publishing overview)');
    return 'saved';
  }

  const trackSetup = async function trackSetup(pkg, { page, base, track, countries: cs, testers: ts }) {
    if (!track) throw new Error('usage: track-setup <pkg> --track internal|alpha|beta|production|"<closed track>" [--countries all|ID,US] [--testers "list"] [--dry-run]');
    log(`■ ${pkg} track ${track}${DRY ? ' (dry run)' : ''}`);
    const url = await trackUrl(page, base, track);
    if (cs) { log('  countries/regions'); await countries(page, url, cs); }
    if (ts) { log('  testers'); await testers(page, url, ts); }
  };
  trackSetup.rollout = rollout;
  return trackSetup;
};
