'use strict';
// Meta for Developers (developers.facebook.com) through the same Chrome profile, signed in with "gpc-cli login facebook".
//
//   meta apps                          apps with App ID and mode (Development / Live)
//   meta create --name "App" [--email e] [--use-case "text"] [--business "name"]
//                                      create an app (default use case "Create & manage app ads with Meta Ads Manager",
//                                      no business portfolio), then print App ID + Client token for strings.xml
//   meta basic <app-id> [--privacy-url u] [--terms-url u] [--deletion-url u] [--category "Games/Puzzle"] [--icon icon.png] [--email e]
//                                      Settings > Basic; without options only shows the current values + Client token
//   meta android <app-id> --package com.x.y [--class com.x.y.MainActivity] [--key-hash h[,h]]
//                                      Android platform (Google Play Store); a key hash may be a SHA-1 (AA:BB:..) from
//                                      Play Console > App integrity, it is converted to base64
//   meta live <app-id> on|off          Live / Development: header switch on older apps, Publish / Unpublish on use-case apps
//                                      (Live needs a reachable privacy policy URL, deletion URL, category, icon)

module.exports = ({ log, die, DRY, HEADED }) => {
  const DEV = 'https://developers.facebook.com';
  const txt = async page => (await page.evaluate(() => document.body.innerText)).replace(/\u200b/g, '');
  const lines = async page => (await txt(page)).split('\n').map(s => s.trim()).filter(Boolean);

  // selectors match English text: force the English UI whatever the Facebook language is (e.g. Indonesian)
  async function go(page, path) {
    const u = new URL(DEV + path); u.searchParams.set('locale', 'en_US');
    await page.goto(u.toString(), { waitUntil: 'domcontentloaded' });
    await page.getByText(/^(My Apps|Log in|Log In)$/).first().waitFor({ timeout: 45000 }).catch(() => {});
    if (/facebook\.com\/login/.test(page.url()) || !/My Apps/.test(await txt(page))) die('not signed in to Facebook: run "gpc-cli login facebook"', 3);
    await page.waitForTimeout(2500); // the React forms fill in after the page shell
  }
  const appId = id => { if (!/^\d{6,}$/.test(id || '')) die('expected a numeric App ID (see: meta apps)'); return id; };

  // ---------------------------------------------------------------- list
  async function apps(page) {
    await go(page, '/apps/');
    // each app card reads: name, "App ID", ": <id>", "Mode: <mode>", ...
    const l = await lines(page), out = [];
    l.forEach((s, i) => { if (s === 'App ID' && /^:\s*\d+$/.test(l[i + 1] || '')) out.push({ name: l[i - 1], id: l[i + 1].replace(/\D/g, ''), mode: (l.slice(i, i + 5).find(x => x.startsWith('Mode:')) || '').replace('Mode:', '').trim() }); });
    return out;
  }

  // ---------------------------------------------------------------- create
  async function create(page, a) {
    if (!a.name) die('usage: meta create --name "App" [--email e] [--use-case "text"] [--business "name"]');
    if (a.name.length > 30) die('app name is max 30 characters');
    const useCase = a.useCase || 'Create & manage app ads with Meta Ads Manager';
    await go(page, '/apps/creation/');
    const next = async () => { await page.getByRole('button', { name: 'Next', exact: true }).last().click(); await page.waitForTimeout(3000); };
    await page.getByLabel('App name', { exact: true }).fill(a.name);
    if (a.email) await page.getByLabel('App contact email', { exact: true }).fill(a.email);
    await next();
    await page.getByText(/^All \(\d+\)$/).click(); await page.waitForTimeout(1000);
    const uc = page.getByText(useCase, { exact: false }).filter({ visible: true });
    if (!await uc.count()) die(`no use case matching "${useCase}"`);
    await uc.first().click(); await next();
    if (a.business) {
      const b = page.getByText(a.business, { exact: true }).filter({ visible: true });
      if (!await b.count()) die(`no business portfolio named "${a.business}"`);
      await b.first().click();
    } else await page.locator('input[value=no_business_portfolio]').check({ force: true });
    await next(); // business
    await next(); // requirements
    const summary = (await lines(page)).join(' ');
    if (!/Create app/.test(summary)) throw new Error('did not reach the Overview step');
    if (DRY) { log(`  would create "${a.name}" · ${useCase} · ${a.business || 'no business portfolio'}`); return null; }
    await page.getByRole('button', { name: 'Create app', exact: true }).click();
    await page.waitForURL(/\/apps\/\d+\//, { timeout: 30000 }).catch(() => {});
    // Facebook sometimes asks for the account password first: in a visible browser, wait for the person to type it
    if (HEADED && /re-enter your password/i.test(await txt(page))) {
      log('  Facebook asks for your password: type it in the browser window (waiting up to 5 minutes)');
      await page.waitForURL(/\/apps\/\d+\//, { timeout: 300000 }).catch(() => {});
    }
    const m = page.url().match(/\/apps\/(\d+)\//);
    if (!m) {
      const t = await txt(page);
      // Facebook sometimes asks for the account password before creating an app
      if (/password/i.test(t)) throw new Error('Facebook asks for your password: run the same command with --headed on a display (VNC) and type it');
      throw new Error('app was not created (still on ' + page.url() + ')');
    }
    log(`  ✓ created "${a.name}" App ID ${m[1]}`);
    return { id: m[1], name: a.name, clientToken: await clientToken(page, m[1]) };
  }

  async function clientToken(page, id) {
    await go(page, `/apps/${id}/settings/advanced/`);
    const t = await page.getByLabel('Client token', { exact: true }).inputValue().catch(() => '');
    log(`  facebook_app_id      ${id}\n  facebook_client_token ${t || '(not found)'}`);
    return t;
  }

  // ---------------------------------------------------------------- settings > basic
  const FIELDS = [['email', 'Contact email'], ['privacyUrl', 'Privacy policy URL'], ['termsUrl', 'Terms of Service URL']];

  // the form posts to /x/apps/<id>/settings/basic/save/, answering "for (;;);{payload:{success, extra:{validation_errors}}}"
  async function saveAndCheck(page) {
    const saved = () => page.waitForResponse(r => /\/settings\/\w+\/save\//.test(r.url()), { timeout: 20000 }).catch(() => null);
    let resp = saved();
    await page.getByText('Save changes', { exact: true }).filter({ visible: true }).last().click();
    let r = await resp;
    if (!r) {
      // a confirmation dialog (e.g. package not found on Google Play) holds the save back
      const dlg = page.getByRole('dialog').filter({ visible: true });
      const ok = dlg.getByRole('button', { name: /Use this package name|Confirm|Continue|Save/i });
      if (!await ok.count()) throw new Error('Save was not sent' + (await dlg.count() ? ': ' + (await dlg.first().innerText()).replace(/\n+/g, ' | ').slice(0, 300) : ''));
      resp = saved(); await ok.first().click(); r = await resp;
      if (!r) throw new Error('Save was not sent after confirming the dialog');
    }
    const body = JSON.parse((await r.text()).replace(/^for \(;;\);/, ''));
    const p = body.payload || {};
    if (!p.success) throw new Error('Save was not accepted: ' + (((p.extra || {}).validation_errors || []).join('; ') || JSON.stringify(body.error || p).slice(0, 300)));
    await page.waitForTimeout(1500);
  }

  async function basic(page, id, a) {
    await go(page, `/apps/${id}/settings/basic/`);
    const changes = [];
    for (const [k, label] of FIELDS) {
      if (!a[k]) continue;
      const f = page.getByLabel(label, { exact: true });
      if (await f.inputValue() !== a[k]) { await f.fill(a[k]); changes.push(`${label} = ${a[k]}`); }
    }
    if (a.deletionUrl) {
      const f = page.getByPlaceholder('You can also provide a link');
      if (await f.inputValue() !== a.deletionUrl) { await f.fill(a.deletionUrl); changes.push(`Data deletion instructions URL = ${a.deletionUrl}`); }
    }
    if (a.category) {
      // "Games/Puzzle": most categories then require a Sub-category
      const [cat, sub] = a.category.split('/').map(s => s.trim());
      const pick = async (label, value) => {
        await page.getByLabel(label, { exact: true }).first().click(); await page.waitForTimeout(1000);
        const o = page.getByRole('option', { name: value, exact: true });
        if (!value || !await o.count()) {
          const have = await page.getByRole('option').allInnerTexts(); await page.keyboard.press('Escape');
          die(`${label}: ${value ? `no "${value}"` : 'required'}; choose one of: ${have.map(s => s.trim()).join(', ')} (e.g. --category "${cat}/${have[0] ? have[0].trim() : ''}")`);
        }
        await o.first().click(); await page.waitForTimeout(1000);
      };
      await pick('Category', cat);
      if (sub || /subcategory is required/i.test(await txt(page))) await pick('Sub-category', sub);
      changes.push(`Category = ${cat}${sub ? ' / ' + sub : ''}`);
    }
    if (a.icon) {
      const fs = require('fs'); if (!fs.existsSync(a.icon)) die('no such file ' + a.icon);
      // the page's only <input type=file> is a legacy Page Tab field: the icon goes through the file chooser
      const [fc] = await Promise.all([page.waitForEvent('filechooser', { timeout: 15000 }), page.getByText('choose file on your device').first().click()]);
      await fc.setFiles(a.icon);
      // "Crop your app icon": keep the default square crop
      const crop = page.getByRole('dialog').filter({ hasText: 'Crop your app icon' });
      await crop.waitFor({ timeout: 20000 });
      await crop.getByRole('button', { name: 'Apply', exact: true }).click(); await page.waitForTimeout(2500);
      changes.push(`App icon = ${a.icon}`);
    }
    if (!changes.length) {
      const r = { id };
      for (const [k, label] of [['name', 'Display name'], ...FIELDS]) r[k] = await page.getByLabel(label, { exact: true }).inputValue().catch(() => '');
      r.deletionUrl = await page.getByPlaceholder('You can also provide a link').inputValue().catch(() => '');
      r.category = (await page.getByLabel('Category', { exact: true }).first().innerText().catch(() => '')).replace(/\u200b/g, '').trim();
      for (const [k, v] of Object.entries(r)) log(`  ${k.padEnd(13)} ${v || '-'}`);
      r.clientToken = await clientToken(page, id);
      return r;
    }
    changes.forEach(c => log('  ' + c));
    if (DRY) { log('  (dry run: not saved)'); return null; }
    await saveAndCheck(page);
    log(`  ✓ saved ${changes.length} change(s)`);
    return { id, changes };
  }

  // ---------------------------------------------------------------- android platform
  // Play Console shows SHA-1 as hex; Facebook wants base64 of the same bytes
  const keyHash = h => /^([0-9a-f]{2}:){19}[0-9a-f]{2}$/i.test(h) ? Buffer.from(h.replace(/:/g, ''), 'hex').toString('base64') : h;

  async function addTokens(page, label, values) {
    const box = page.getByRole('combobox', { name: label, exact: true }).or(page.getByLabel(label, { exact: true })).first();
    const section = await box.evaluate(e => e.closest('[role=group], fieldset, div[class]').parentElement.parentElement.innerText).catch(() => '');
    const added = [];
    for (const v of values) {
      if (section.includes(v)) continue;
      await box.fill(v); await box.press('Enter'); await page.waitForTimeout(600);
      added.push(v);
    }
    return added;
  }

  async function android(page, id, a) {
    if (!a.package) die('usage: meta android <app-id> --package com.x.y [--class com.x.y.MainActivity] [--key-hash h[,h]]');
    const cls = a.className || `${a.package}.MainActivity`;
    await go(page, `/apps/${id}/settings/basic/`);
    const changes = [];
    if (!await page.getByLabel('Class name', { exact: true }).count()) {
      await page.getByText('Add platform', { exact: true }).click(); await page.waitForTimeout(2000);
      let d = page.getByRole('dialog').filter({ hasText: 'Select platform' });
      await d.getByText('Android', { exact: true }).click(); await d.getByRole('button', { name: 'Next', exact: true }).click(); await page.waitForTimeout(2000);
      d = page.getByRole('dialog').filter({ hasText: 'Select Android Store' });
      await d.getByRole('combobox').click(); await page.waitForTimeout(1000);
      await page.getByRole('option', { name: 'Google Play Store', exact: true }).click();
      await page.keyboard.press('Escape').catch(() => {}); await page.waitForTimeout(500);
      await page.getByRole('dialog').filter({ hasText: 'Select Android Store' }).getByRole('button', { name: 'Next', exact: true }).click();
      await page.waitForTimeout(2500);
      changes.push('Android platform (Google Play Store) added');
    }
    for (const p of await addTokens(page, 'Package Names', [a.package])) changes.push(`Package name + ${p}`);
    const c = page.getByLabel('Class name', { exact: true });
    if (await c.inputValue() !== cls) { await c.fill(cls); changes.push(`Class name = ${cls}`); }
    if (a.keyHash) for (const h of await addTokens(page, 'Key hashes', a.keyHash.split(',').map(s => keyHash(s.trim())))) changes.push(`Key hash + ${h}`);
    if (!changes.length) { log(`  Android already set: ${a.package} · ${cls}`); return { id, changes }; }
    changes.forEach(x => log('  ' + x));
    if (DRY) { log('  (dry run: not saved)'); return null; }
    await saveAndCheck(page);
    // Saved only if it is still there after a reload
    await go(page, `/apps/${id}/settings/basic/`);
    if (await page.getByLabel('Class name', { exact: true }).inputValue().catch(() => '') !== cls) throw new Error('Android settings did not stick after Save');
    log('  ✓ Android platform saved');
    return { id, changes };
  }

  // ---------------------------------------------------------------- app mode
  // older apps: header switch "App Mode: Development | Live" (checked = Live);
  // use-case apps: no switch, a Publish page (/go_live/) and "Published"/"Unpublished" in the side menu
  async function state(page, id) {
    await go(page, `/apps/${id}/settings/basic/`);
    const t = await txt(page);
    if (/App Mode:/.test(t)) return { kind: 'switch', live: await page.getByRole('switch').first().isChecked() };
    const m = t.match(/\n\s*(Published|Unpublished)\s*\n/);
    if (!m) throw new Error('could not read the app mode (no "App Mode" switch, no Published/Unpublished status)');
    return { kind: 'publish', live: m[1] === 'Published' };
  }

  async function confirmDialog(page) {
    const d = page.getByRole('dialog').filter({ visible: true });
    await d.first().waitFor({ timeout: 10000 }).catch(() => {}); // e.g. "Invalid Privacy Policy URL" comes a few seconds later
    if (!await d.count()) return;
    const text = (await d.first().innerText()).replace(/\n+/g, ' | ');
    if (/successfully/i.test(text)) { await d.first().getByRole('button', { name: /^(Done|Close|OK)$/ }).last().click().catch(() => {}); await page.waitForTimeout(2000); return; }
    const ok = d.first().getByRole('button', { name: /^(Switch Mode|Switch mode|Confirm|Go live|Switch|Publish|Unpublish|Yes, I.m sure\.?)$/ });
    if (!await ok.count()) throw new Error('Meta did not allow the change: ' + text.slice(0, 400));
    await ok.last().click(); await page.waitForTimeout(4000);
  }

  async function live(page, id, want) {
    if (!['on', 'off'].includes(want)) die('usage: meta live <app-id> on|off');
    const on = want === 'on', name = v => v ? 'Live' : 'Development';
    const s = await state(page, id);
    if (s.live === on) { log(`  already ${name(s.live)}`); return { id, live: s.live }; }
    if (DRY) { log(`  would switch to ${name(on)}${s.kind === 'publish' ? ' (Publish page)' : ''}`); return null; }
    if (s.kind === 'switch') {
      await page.getByRole('switch').first().click({ force: true }); await page.waitForTimeout(3000);
    } else {
      await go(page, `/apps/${id}/go_live/`);
      const b = page.getByRole('button', { name: on ? 'Publish' : 'Unpublish', exact: true }).filter({ visible: true });
      if (!await b.count()) throw new Error(`no ${on ? 'Publish' : 'Unpublish'} button: ` + (await lines(page)).filter(x => /required|complete|must|before/i.test(x)).slice(0, 4).join(' | '));
      await b.last().click(); await page.waitForTimeout(3000);
    }
    await confirmDialog(page);
    const now = (await state(page, id)).live;
    if (now !== on) throw new Error(`still ${name(now)} after the change`);
    log(`  ✓ ${name(now)}`);
    return { id, live: now };
  }

  return async (sub, a, { page }) => {
    if (sub === 'apps') {
      const r = await apps(page);
      for (const x of r) log(`  ${x.id.padEnd(17)} ${x.mode.padEnd(16)} ${x.name}`);
      if (!r.length) log('  (no apps)');
      return r;
    }
    if (sub === 'create') return create(page, a);
    if (sub === 'basic') return basic(page, appId(a.key), a);
    if (sub === 'android') return android(page, appId(a.key), a);
    if (sub === 'live') return live(page, appId(a.key), a.value);
    die('usage: meta <apps|create|basic|android|live> ... (gpc-cli help)');
  };
};
