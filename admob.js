'use strict';
// AdMob (admob.google.com) through the same signed-in Chrome profile as Play Console.
// There is no public API for creating AdMob apps or ad units, so the web UI is driven headless.
const fs = require('fs');

const AD = 'https://admob.google.com/v2/apps';
const FORMATS = {   // CLI name -> label of the "Select" button on the Create ad unit page
  banner: 'Banner', interstitial: 'Interstitial', 'rewarded-interstitial': 'Rewarded interstitial',
  rewarded: 'Rewarded', native: 'Native advanced', 'app-open': 'App open',
};
const PROP = { banner: 'admobBannerId', interstitial: 'admobInterstitialId', 'rewarded-interstitial': 'admobRewardedInterstitialId',
  rewarded: 'admobRewardedId', native: 'admobNativeId', 'app-open': 'admobAppOpenId' };

module.exports = ({ log, die, DRY }) => {
  const text = page => page.evaluate(() => document.body.innerText);
  // selectors match English text: force the English UI whatever the account language is (e.g. Indonesian)
  const en = url => { const u = new URL(url); u.searchParams.set('hl', 'en'); return u.toString(); };
  async function go(page, url) {
    await page.goto(en(url), { waitUntil: 'domcontentloaded' });
    if (/accounts\.google\.com/.test(page.url())) die('session expired: run "gpc-cli login" again', 3);
    if (/signup|welcome/i.test(page.url())) die('this Google account has no AdMob account (' + page.url() + ')');
  }
  async function waitText(page, re, ms = 60000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { const t = await text(page); if (re.test(t)) return t; await page.waitForTimeout(1000); }
    throw new Error('timed out waiting for ' + re + ' on ' + page.url());
  }

  // every AdMob app: name, appId (~number), numeric id, status, package (null when not linked to a store), units
  async function apps(page) {
    await go(page, `${AD}/list`);
    let t = await waitText(page, /Show rows|Add your first app|You don't have any apps/);
    const out = [];
    for (let guard = 0; guard < 20; guard++) {
      const body = t.slice(t.indexOf('Ad units'), t.lastIndexOf('Show rows'));
      const parts = body.split(/\n(?:Android|iOS)\ncontent_copy\n/);
      for (let i = 1; i < parts.length; i++) {
        const name = parts[i - 1].trim().split('\n').pop().trim();
        const seg = parts[i];
        const m = seg.match(/(ca-app-pub-\d+)~\s*\n?\s*(\d+)/); if (!m) continue;
        const lines = seg.split('\n').map(s => s.trim()).filter(Boolean);
        const pkg = lines.find(l => /^[a-z][\w]*(\.[\w]+)+$/i.test(l) && !/^ca-app-pub/.test(l)) || null;
        const units = (seg.match(/(\d+) active/) || [])[1];
        const status = lines.find(l => /^(Ready|Requires review|Getting ready|Limited|Disabled|Rejected)/i.test(l)) || '';
        const detail = lines[lines.indexOf(status) + 1] || '';
        out.push({ name, appId: `${m[1]}~${m[2]}`, id: m[2], pkg, status: (status + (detail ? ' / ' + detail : '')).trim(), units: units == null ? null : +units });
      }
      const next = page.locator('material-button[aria-label="Go to the next page"]:not([disabled])');
      const disabled = await page.locator('material-button[aria-label="Go to the next page"]').first().getAttribute('aria-disabled').catch(() => 'true');
      if (!(await next.count()) || disabled === 'true') break;
      await next.first().click(); await page.waitForTimeout(3000); t = await text(page);
    }
    return out;
  }

  async function findApp(page, key) {
    const list = await apps(page);
    const k = String(key).replace(/^ca-app-pub-\d+~/, '');
    return { list, app: list.find(a => a.pkg === key || a.id === k || a.name === key) };
  }

  async function units(page, app) {
    await go(page, `${AD}/${app.id}/adunits/list`);
    const t = await waitText(page, /Show rows|Create ad units to display ads/);
    const re = /([^\n]+)\n(ca-app-pub-\d+\/\d+)\ncontent_copy\n([^\n]+)/g; const out = []; let m;
    while ((m = re.exec(t))) out.push({ name: m[1].trim(), unitId: m[2], format: m[3].trim() });
    return out;
  }

  // create an app: linked to Google Play (pkg is listed on the store) or, with listed=false, an unlisted app
  async function createApp(page, { pkg, name, listed }) {
    const { list, app } = await findApp(page, pkg || name);
    if (app) { log(`= AdMob app already exists: ${app.name} ${app.appId}`); return app; }
    await go(page, `${AD}/create`);
    await waitText(page, /Is the app listed/);
    await page.locator('material-radio', { hasText: 'Android' }).click();
    if (listed) await page.locator('material-radio', { hasText: 'Yes, the app is listed' }).click();
    else await page.locator('material-radio', { hasText: /^\s*radio_button_unchecked\s*No\s*$/ }).click();
    await page.locator('material-button', { hasText: 'Continue' }).click();
    if (listed) {
      const box = page.locator('input[aria-label^="Search by app name"]');
      await box.waitFor(); await box.fill(pkg); await page.locator('material-button', { hasText: /^\s*Search\s*$/ }).click();
      const t = await waitText(page, /\d+ - \d+ of \d+|No results|couldn't find/i, 45000);
      const n = (t.match(/\d+ - \d+ of (\d+)/) || [])[1];
      if (n !== '1') throw new Error(`Google Play search for ${pkg} returned ${n || 'no'} result(s); is the app published on Play?`);
      const row = t.slice(t.indexOf('Add app') + 7, t.indexOf('Show rows')).trim().split('\n').filter(Boolean);
      log(`  Play result: ${row.slice(0, 3).join(' | ')}`);
      if (name && row[0] && row[0].trim() !== name) log(`  ! result name "${row[0]}" differs from --name "${name}"`);
      if (DRY) { log(`  dry-run: would link ${pkg} and click Add app`); return null; }
      await page.locator('material-button[aria-label="Add"]').first().click();
      await page.waitForTimeout(1500);
      await page.locator('material-button', { hasText: /^\s*Continue\s*$/ }).last().click();
      await page.waitForTimeout(3000);
      const t2 = await text(page);
      if (/User metrics/i.test(t2)) log('  (user metrics left at the default)');
    } else {
      if (!name) throw new Error('--name is required for an app that is not on a store');
      const inp = page.locator('input').first(); await inp.waitFor(); await inp.fill(name);
      if (DRY) { log(`  dry-run: would add unlisted app "${name}"`); return null; }
    }
    await page.locator('material-button', { hasText: /^\s*Add app\s*$/ }).click();
    await waitText(page, /successfully (added|verified)|You've added/i, 90000);
    // the list can lag a few seconds; an unlisted app has no package yet, so match it by name too
    let again = { app: null };
    for (let i = 0; i < 6 && !again.app; i++) {
      if (i) await page.waitForTimeout(5000);
      again = await findApp(page, pkg || name);
      if (!again.app && name) again.app = again.list.find(a => !a.pkg && a.name === name) || null;
    }
    if (!again.app) throw new Error('app was added but is not in the AdMob app list yet');
    log(`+ AdMob app ${again.app.name}: ${again.app.appId}${listed ? ' (linked to Google Play)' : ' (not on a store yet)'}`);
    return again.app;
  }

  async function createUnit(page, app, format, name) {
    const label = FORMATS[format]; if (!label) throw new Error(`unknown format ${format} (${Object.keys(FORMATS).join(', ')})`);
    const have = (await units(page, app)).find(u => u.name === name);
    if (have) { log(`= ad unit already exists: ${name} ${have.unitId}`); return have; }
    if (DRY) { log(`  dry-run: would create ${label} ad unit "${name}" in ${app.name}`); return null; }
    await go(page, `${AD}/${app.id}/adunits/create`);
    await waitText(page, /Select ad format/);
    await page.locator(`material-button[aria-label="${label}"]`).click();
    await waitText(page, /Ad unit name/);
    await page.locator('input').first().fill(name);
    await page.waitForTimeout(600);
    await page.locator('material-button', { hasText: /^\s*Create ad unit\s*$/ }).click();
    await waitText(page, /successfully created/i, 60000);
    let id = (await waitText(page, /ca-app-pub-\d+\/\d+/, 20000).catch(() => '')).match(/ca-app-pub-\d+\/\d+/);
    id = id ? id[0] : ((await units(page, app)).find(u => u.name === name) || {}).unitId;
    if (!id) throw new Error('ad unit created but its id was not found');
    log(`+ ${label} ad unit ${name}: ${id}`);
    return { name, unitId: id, format: label };
  }

  return async function run(sub, args, { page }) {
    if (sub === 'list') {
      const list = await apps(page);
      for (const a of list) log(`${a.name.padEnd(32)} ${a.appId.padEnd(40)} ${(a.pkg || '(no store)').padEnd(28)} units=${a.units ?? '-'}  ${a.status}`);
      return list;
    }
    if (sub === 'units') {
      const { app } = await findApp(page, args.key); if (!app) throw new Error(args.key + ' is not in AdMob');
      const u = await units(page, app);
      log(`${app.name} ${app.appId}`); for (const x of u) log(`  ${x.format.padEnd(22)} ${x.unitId.padEnd(40)} ${x.name}`);
      if (!u.length) log('  (no ad units)');
      return { app, units: u };
    }
    if (sub === 'create-app') {
      if (!args.pkg && !args.name) throw new Error('usage: admob create-app --package com.x.y [--name "App"] [--unlisted]');
      return createApp(page, { pkg: args.pkg, name: args.name, listed: !args.unlisted && !!args.pkg });
    }
    if (sub === 'create-unit' || sub === 'setup') {
      const formats = (args.formats || 'banner').split(',').map(s => s.trim()).filter(Boolean);
      for (const f of formats) if (!FORMATS[f]) throw new Error(`unknown format ${f} (${Object.keys(FORMATS).join(', ')})`);
      const key = args.key || args.pkg;
      if (!key) throw new Error('usage: admob ' + sub + ' <package|app-id> [--name "App"] [--formats banner,...]');
      let { app, list } = await findApp(page, key);
      // an unlisted app has no package in AdMob: match it by name so a re-run never creates a duplicate
      if (!app && args.name) app = list.find(a => !a.pkg && a.name === args.name);
      if (!app && sub === 'setup') app = await createApp(page, { pkg: key, name: args.name, listed: !args.unlisted });
      if (!app) { if (DRY) return null; throw new Error(key + ' is not in AdMob (use "admob setup" or "admob create-app" first)'); }
      const short = args.prefix || (app.pkg || key).split('.').pop().toLowerCase().replace(/[^a-z0-9]+/g, '');
      const made = [];
      for (const f of formats) made.push({ f, u: await createUnit(page, app, f, formats.length === 1 && args.name && sub === 'create-unit' ? args.name : `${short}-${f}`) });
      const props = [`admobAppId=${app.appId}`, ...made.filter(x => x.u).map(x => `${PROP[x.f]}=${x.u.unitId}`)];
      log('\n# admob.properties\n' + props.join('\n'));
      if (args.out && !DRY) {
        let cur = fs.existsSync(args.out) ? fs.readFileSync(args.out, 'utf8') : '# ID AdMob asli (jangan di-commit)\n';
        for (const line of props) {
          const k = line.split('=')[0]; const re = new RegExp(`^${k}=.*$`, 'm');
          cur = re.test(cur) ? cur.replace(re, line) : cur.replace(/\n?$/, '\n') + line + '\n';
        }
        fs.writeFileSync(args.out, cur); log(`written to ${args.out}`);
      }
      return { app, units: made.map(x => x.u) };
    }
    throw new Error('usage: admob <list|units|create-app|create-unit|setup> ... (gpc-cli help)');
  };
};
