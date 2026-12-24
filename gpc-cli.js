#!/usr/bin/env node
// gpc-cli: Play Console actions the Publishing API does not offer (managed publishing),
// driven headless through a dedicated Chrome profile.
//
//   gpc-cli login [facebook]           open a normal Chrome window once to sign in (profile is kept); facebook = Meta for Developers
//   gpc-cli status [pkg...]            show publishing state of every app (or the given packages)
//   gpc-cli publish [pkg...|--all]     click "Publish N changes" for apps whose changes are ready
//   gpc-cli managed on|off [pkg...|--all]  managed publishing: off = Google publishes approved changes automatically
//   gpc-cli send-review [pkg...|--all] [--restart-review]  click "Send N changes for review" for apps with unsent changes
//                                      (--restart-review: allow cancelling and restarting a review already in progress)
//   gpc-cli issues [pkg...]            policy issues (rejections, warnings) with evidence and how to fix
//   gpc-cli data-safety-export <pkg> [--out file.csv]   download the Data safety form as CSV
//   gpc-cli data-safety-update <pkg> --file file.csv    upload a Data safety CSV (through gpc / Publishing API)
//   gpc-cli create --name "App" --package com.x.y [--lang en-GB] [--game] [--paid] --accept-declarations [--dry-run]
//   gpc-cli contact-email <pkg...> [--email e]  set the app contact e-mail (default: signed-in account)
//   gpc-cli app-content <pkg> --file decl.json [--only a,b] [--dry-run] | --status | --scan   App content declarations (--scan: every tick box and its config key)
//   gpc-cli track-setup <pkg> --track internal|alpha|beta|production [--countries all|ID,US] [--testers "list"]   track countries + testers
//   gpc-cli setup-status <pkg>         dashboard checklist: what is still needed before the app can be released
//   gpc-cli release <pkg> --aab app.aab [--mapping mapping.txt] [--notes notes.json] [--version-code N] [--tracks internal,alpha,beta,production] [--release-status draft|completed] [--dry-run]
//                                      upload once to internal, then assign to the other tracks (refuses AABs with AdMob test IDs)
//   gpc-cli rollout <pkg> [--tracks alpha,beta,production] [--notes notes.json] [--dry-run]
//                                      confirm draft releases (release notes, preview checks, Save), then use send-review
//   gpc-cli listing <init|set|add-image|copy-images|check|push> <pkg> ...   app name, descriptions, graphics (gpc-cli listing help)
//   gpc-cli data-safety-preset <in.csv> --preset admob [--out file.csv]   fill a Data safety CSV from presets/<name>.json
//   gpc-cli admob list | units <pkg>   AdMob apps (app ID, package, status) / ad units of one app
//   gpc-cli admob setup <pkg> --formats banner,rewarded [--name "App"] [--unlisted] [--out admob.properties]
//                                      create the AdMob app (linked to Google Play, or --unlisted) if missing + ad units
//   gpc-cli admob create-app --package com.x.y | --name "App" --unlisted ;  admob create-unit <pkg> --formats f[,f] [--name n]
//                                      formats: banner interstitial rewarded rewarded-interstitial native app-open
//   gpc-cli adsense sites | check <domain> | add-site <domain> | verify <domain> [--method code|meta|ads-txt] | request-review <domain>
//   gpc-cli adsense auto-optimize <domain> on|off   Auto optimize (ad format experiments) per site
//   gpc-cli adsense units | create-unit --name n [--type display|in-article|multiplex] [--out unit.html]
//                                      AdSense for websites: sites, ownership check/verify, review, ad units + <ins> snippet
//   gpc-cli search sites | inspect <url> | request-index <url> | sitemaps <domain|url> | sitemap-add <sitemap-url>
//                                      Search Console: properties, URL inspection, Request indexing, sitemaps
//   gpc-cli meta apps | create --name "App" [--use-case "text"] [--business "name"] | basic <app-id> [--privacy-url u]
//                [--terms-url u] [--deletion-url u] [--category c] [--icon f.png] | android <app-id> --package p [--class c]
//                [--key-hash h|SHA-1] | live <app-id> on|off      Meta for Developers (sign in: gpc-cli login facebook)
//   gpc-cli fb token --app <app-id> --headed | pages | reels|stats|recaption --page <id|name> [--from dir] [--min-views 2000] [--max 1]
//                                      Facebook Page Reels from the whatif-automation Shorts (Graph API)
//   gpc-cli fb reel-info <fb-video> | groups list|add|remove|shared ...   share Reels to groups BY HAND (list, log, waits)
//   gpc-cli aistudio projects | keys [--project p] | usage [--days 30] | create --project p --name n | delete|restore|key-string <uid> --project p
//                | restrict <uid> --project p --services a,b      Gemini / AI Studio API keys (Google Cloud APIs, gcloud login)
//   gpc-cli threads auth-url | auth --code c | refresh | me | post --text t [--image u,u] [--video u] [--link u] | schedule --at "Y-M-D H:M" ...
//                | queue | cancel <id> | run-due | posts | replies <id> | reply <id> --text t | hide <id> [--unhide] | delete <id>   Threads
//   gpc-cli cf verify | zones | security <domain> | rules <domain> | events <domain> [--path p] [--ua t] [--hours 24] | dns <domain>
//                                      Cloudflare, read-only (API token in ~/.config/gpc-cli/cloudflare-token)
//   gpc-cli gcp projects | info --project p | create --project id --name n [--firebase] | services|enable|disable <api> --project p
//                | apps | add-android --package p | add-sha <app-id> --key-hash h | android-config <app-id> [--out f] | auth | users
//                | firestore [--path col/doc] | logs [--hours 24] [--severity WARNING] | fcm --topic t|--device tok --title t --text b [--data json]
//                                      Google Cloud / Firebase projects (official APIs, gcloud login)
//
// Options: --dry-run (show what would be clicked), --headed (show the browser), --json,
//          --developer <id> (default from config), --refresh (rebuild the package -> app id cache)
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), { spawn, spawnSync } = require('child_process');
const { chromium } = require('playwright-core');

const CONF_DIR = path.join(os.homedir(), '.config', 'gpc-cli');
const PROFILE = path.join(CONF_DIR, 'chrome-profile');
const CONF = path.join(CONF_DIR, 'config.json');
const CHROME = process.env.GPC_PUBLISH_CHROME || '/usr/bin/google-chrome';
// same flag for the manual login and the automated runs, so cookies stay readable in both
const CHROME_ARGS = ['--password-store=basic', '--no-first-run', '--no-default-browser-check'];
const BASE = 'https://play.google.com/console/u/0/developers';

const argv = process.argv.slice(2);
// raw arguments after the command, for sub-tools that parse their own options (listing uses --lang/--type too)
const RAW = process.argv.slice(3).filter(a => a !== '--dry-run');
const flag = n => { const i = argv.indexOf(n); if (i < 0) return false; argv.splice(i, 1); return true; };
const opt = n => { const i = argv.indexOf(n); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const DRY = flag('--dry-run'), HEADED = flag('--headed'), JSONOUT = flag('--json'), REFRESH = flag('--refresh'), ALL = flag('--all');
const RESTART = flag('--restart-review');
const devOpt = opt('--developer'), OUT = opt('--out'), FILE = opt('--file'), PRESET = opt('--preset'), NAME = opt('--name'), EMAIL = opt('--email'), PACKAGE = opt('--package'), LANG = opt('--lang'), ONLY = opt('--only'), TRACK = opt('--track'), COUNTRIES = opt('--countries'), TESTERS = opt('--testers'), AAB = opt('--aab'), MAPPING = opt('--mapping'), TRACKS = opt('--tracks'), RSTATUS = opt('--release-status'), VCODE = opt('--version-code'), FORMATS = opt('--formats'), NOTES = opt('--notes'), PREFIX = opt('--prefix'), ATYPE = opt('--type'), METHOD = opt('--method');
const CLASS = opt('--class'), KEYHASH = opt('--key-hash'), PRIVACY = opt('--privacy-url'), TERMS = opt('--terms-url'), DELETION = opt('--deletion-url'), CATEGORY = opt('--category'), ICON = opt('--icon'), USECASE = opt('--use-case'), BUSINESS = opt('--business');
const FBAPP = opt('--app'), FBPAGE = opt('--page'), FROM = opt('--from'), MINVIEWS = opt('--min-views'), MAX = opt('--max');
const GPROJECT = opt('--project'), GSERVICES = opt('--services'), GDAYS = opt('--days');
const TTEXT = opt('--text'), TIMAGE = opt('--image'), TVIDEO = opt('--video'), TLINK = opt('--link'), TREPLY = opt('--reply-control'), TAT = opt('--at'), TCODE = opt('--code'), TSTATE = opt('--state'), TLIMIT = opt('--limit'), TFIRST = opt('--first-reply'), TTOPIC = opt('--topic');
const TUNHIDE = flag('--unhide'), TFORCE = flag('--force');
const FURL = opt('--url'), FRULES = opt('--rules'), FEVERY = opt('--every'), FGROUP = opt('--group'), FREEL = opt('--reel');
const CPATH = opt('--path'), CUA = opt('--ua'), CHOURS = opt('--hours');
const GTITLE = opt('--title'), GDEVICE = opt('--device'), GSEVERITY = opt('--severity'), GFIREBASE = flag('--firebase'), GDATA = opt('--data');
const STATUS = flag('--status'), SCAN = flag('--scan'), GAME = flag('--game'), PAID = flag('--paid'), ACCEPT = flag('--accept-declarations'), UNLISTED = flag('--unlisted');
const cmd = argv.shift(); const pkgs = argv;

fs.mkdirSync(CONF_DIR, { recursive: true });
const conf = fs.existsSync(CONF) ? JSON.parse(fs.readFileSync(CONF, 'utf8')) : {};
const save = () => fs.writeFileSync(CONF, JSON.stringify(conf, null, 2));
if (devOpt) { conf.developer = devOpt; save(); }
const log = (...a) => { if (!JSONOUT) console.log(...a); };
const die = (m, code = 1) => { console.error('gpc-cli: ' + m); process.exit(code); };

function usage() {
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, fs.readFileSync(__filename, 'utf8').split('\n').indexOf("'use strict';")).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
}

async function login(site) {
  if (site === 'facebook') {
    // same profile: Meta for Developers reuses the Facebook session cookies
    log('Opening Chrome with the gpc-cli profile. Sign in to the Facebook account that owns the Meta developer apps, then close the window.');
    await new Promise(res => spawn(CHROME, [...CHROME_ARGS, `--user-data-dir=${PROFILE}`, 'https://www.facebook.com/login/?next=https%3A%2F%2Fdevelopers.facebook.com%2Fapps%2F'], { stdio: 'ignore' }).on('exit', res));
    const { ctx, page } = await open();
    try {
      await page.goto('https://developers.facebook.com/apps/?locale=en_US', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(5000);
      const t = await page.evaluate(() => document.body.innerText);
      log(/Create app/i.test(t) ? 'OK, signed in to Meta for Developers.' : 'Not signed in yet (no "Create app" on developers.facebook.com/apps); run "gpc-cli login facebook" again.');
    } finally { await ctx.close(); }
    return;
  }
  log('Opening Chrome with the gpc-cli profile. Sign in to the Google account that owns the Play developer account,');
  log('open Play Console once, then close the window.');
  await new Promise(res => {
    const p = spawn(CHROME, [...CHROME_ARGS, `--user-data-dir=${PROFILE}`, 'https://play.google.com/console'], { stdio: 'ignore' });
    p.on('exit', res);
  });
  log('Chrome closed. Checking the session headless...');
  const { ctx, page } = await open();
  try { const dev = await developerId(page); log(`OK, signed in. Developer account ${dev}.`); }
  finally { await ctx.close(); }
}

async function open() {
  if (!fs.existsSync(PROFILE)) die('not signed in yet: run "gpc-cli login" first');
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    executablePath: CHROME, headless: !HEADED, args: CHROME_ARGS, viewport: { width: 1400, height: 1000 }, locale: 'en-GB',
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  page.setDefaultTimeout(45000);
  // Play Console feedback survey ("Please help us improve Play Console") can cover buttons: always decline it
  await page.addLocatorHandler(page.getByText('Please help us improve Play Console'), async () => {
    const no = page.getByText(/^\s*No,? thanks\s*$/i);
    if (await no.count()) await no.first().click().catch(() => {});
    else await page.keyboard.press('Escape').catch(() => {});
  }, { noWaitAfter: true });
  // the same survey is usually drawn inside a Google feedback/HaTS iframe
  const survey = page.locator('iframe[src*="hats"], iframe[src*="survey"], iframe[src*="feedback"], iframe[title*="urvey"]');
  await page.addLocatorHandler(survey.filter({ visible: true }).first(), async () => {
    for (const el of await survey.elementHandles()) {
      const box = await el.boundingBox().catch(() => null); if (!box || box.width < 2) continue;
      const fr = await el.contentFrame().catch(() => null);
      const no = fr && fr.getByText(/^\s*No,? thanks\s*$/i);
      if (no && await no.count().catch(() => 0)) await no.first().click({ timeout: 3000 }).catch(() => {});
      await el.evaluate(e => { const host = e.closest('[role=dialog], .hats, div[style*="fixed"]') || e; host.remove(); }).catch(() => {});
    }
  }, { noWaitAfter: true });
  return { ctx, page };
}

async function goto(page, url) {
  // selectors match English text: force the English UI whatever the Google account language is (e.g. Indonesian)
  const u = new URL(url); if (/google\.com$/.test(u.hostname)) u.searchParams.set('hl', 'en');
  await page.goto(u.toString(), { waitUntil: 'domcontentloaded' });
  if (/accounts\.google\.com/.test(page.url())) die('session expired: run "gpc-cli login" again', 3);
}

// e-mail of the signed-in Google account (used wherever a form asks for an e-mail, e.g. the app contact e-mail)
async function accountEmail(page) {
  if (EMAIL) return EMAIL;
  if (conf.email) return conf.email;
  if (!/play\.google\.com\/console/.test(page.url())) await goto(page, `${BASE}/${conf.developer || ''}`);
  await page.waitForSelector('[aria-label^="Google Account:"]', { timeout: 60000 }).catch(() => {});
  const label = await page.locator('[aria-label^="Google Account:"]').first().getAttribute('aria-label').catch(() => null);
  const m = (label || '').match(/\(([^)\s]+@[^)\s]+)\)/);
  if (!m) die('could not read the signed-in account e-mail; pass --email');
  conf.email = m[1]; save(); return m[1];
}

async function developerId(page) {
  if (conf.developer) return conf.developer;
  await goto(page, BASE);
  await page.waitForURL(/\/developers\/\d+\/|\/signup|choose/i, { timeout: 45000 }).catch(() => {});
  let m = page.url().match(/developers\/(\d+)/);
  if (!m) {   // "Choose developer account" screen: take the only/first entry
    const entry = page.locator('a[href*="/developers/"], developer-item').first();
    await entry.waitFor({ timeout: 30000 }).catch(() => {});
    if (await entry.count()) { await entry.click(); await page.waitForURL(/developers\/\d+/); m = page.url().match(/developers\/(\d+)/); }
  }
  if (!m) die('no Play developer account for this Google account (' + page.url() + '); run login with the right account or pass --developer <id>');
  conf.developer = m[1]; save(); return m[1];
}

// package name -> Console app id, read from the home page's app table
async function appMap(page, dev) {
  if (conf.apps && Object.keys(conf.apps).length && !REFRESH) return conf.apps;
  await goto(page, `${BASE}/${dev}/home`);
  await page.waitForSelector('a[href*="/app/"]', { timeout: 60000 });
  await page.waitForTimeout(2000);
  const readRows = () => page.evaluate(() => {
    // one <tr> per app: its link carries the Console app id, its text the package (drafts without a bundle have none)
    const out = {};
    for (const tr of document.querySelectorAll('tr')) {
      const a = tr.querySelector('a[href*="/app/"]'); if (!a) continue;
      const id = (a.getAttribute('href').match(/\/app\/(\d+)/) || [])[1]; if (!id) continue;
      const lines = tr.innerText.split('\n').map(s => s.trim()).filter(Boolean);
      const name = (a.getAttribute('aria-label') || '').replace(/^View /, '') || lines[0];
      const pkg = lines.find(l => /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/i.test(l) && l.includes('.'));
      out[pkg || 'draft:' + name] = { id, name };
    }
    return out;
  });
  // the app table is paged ("1 - 10 of 18"): read every page
  const range = () => page.evaluate(() => (document.body.innerText.match(/\d+ - \d+ of \d+/) || [''])[0]);
  const apps = {};
  for (let i = 0; i < 50; i++) {
    Object.assign(apps, await readRows());
    const next = page.locator('[aria-label="Go to the next page"]').first();
    if (!(await next.count()) || (await next.getAttribute('aria-disabled')) === 'true') break;
    const before = await range();
    await next.click();
    await page.waitForFunction(b => !(document.body.innerText.match(/\d+ - \d+ of \d+/) || [''])[0].includes(b), before, { timeout: 30000 });
    await page.waitForTimeout(1000);
  }
  if (!Object.keys(apps).length) die('could not read the app list from Play Console home');
  log(`(${Object.keys(apps).length} apps found in Play Console)`);
  conf.apps = apps; save(); return apps;
}

const SECTIONS = ['Changes ready to publish', 'Changes in review', 'Changes not yet sent for review', 'Changes not yet submitted for review', 'Changes rejected'];

// Publishing overview: the "Managed publishing on/off" chip opens a menu with both modes; a dialog may ask to confirm.
async function setManaged(page, mode) {
  await page.locator('[role=button]').filter({ hasText: /Managed publishing (on|off)/ }).first().click();
  await page.waitForTimeout(1500);
  const want = new RegExp('^\\s*Managed publishing ' + mode + '\\b');
  const opt = page.locator('[role=menuitem]:visible, [role=option]:visible, [role=radio]:visible, material-select-item:visible, [role=menuitemradio]:visible')
    .filter({ hasText: want });
  if (await opt.count()) await opt.first().click();
  else await page.getByText('Managed publishing ' + mode, { exact: true }).last().click();
  await page.waitForTimeout(2000);
  // confirmation dialog (wording varies): click its primary button if present
  const dlg = page.locator('[role=dialog]:visible, [role=alertdialog]:visible');
  if (await dlg.count()) {
    const btn = dlg.first().locator('button:visible, [role=button]:visible').filter({ hasText: /^(Turn (on|off).*|Confirm|Save|OK|Publish.*)$/ });
    if (await btn.count()) await btn.last().click();
    await page.waitForTimeout(3000);
  }
  await page.waitForFunction(m => new RegExp('Managed publishing ' + m).test(document.body.innerText.split('Changes')[0]), mode, { timeout: 30000 });
}

async function readPublishing(page, dev, appId) {
  await goto(page, `${BASE}/${dev}/app/${appId}/publishing`);
  await page.waitForFunction(() => /Managed publishing (on|off)/.test(document.body.innerText), null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  return page.evaluate((SECTIONS) => {
    const text = document.body.innerText;
    const managed = (text.match(/Managed publishing (on|off)/) || [])[1] || '?';
    const last = (text.match(/Last published on ([^\n]+)/) || [])[1] || '';
    const sections = {};
    const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
    let cur = null;
    for (const l of lines) {
      if (SECTIONS.includes(l)) { cur = l; sections[cur] = []; continue; }
      if (!cur) continue;
      if (/^[a-z]+(_[a-z]+)*$/.test(l)) continue;   // material icon names (expand_less, more_vert, play_prism ...)
      if (/^(Product updates|Status dashboard|©)/.test(l)) { cur = null; continue; }
      if (/^(Item changed|Description|Hide|Show|Remove changes|Publish \d+ changes?|(Send|Submit) \d+ changes? for review|Save for later|Learn more|Running quick checks.*|These checks help.*|When you send changes.*|Up to \d+ minutes? remaining|Your changes are now in review.*|Changes that are ready to be published.*|once they're approved by Google)$/.test(l)) continue;
      sections[cur].push(l);
    }
    // Play Console buttons are <material-button role="button">, not <button>
    const btn = [...document.querySelectorAll('button,[role="button"]')]
      .filter(b => b.offsetParent !== null && b.getAttribute('aria-disabled') !== 'true')
      .map(b => b.innerText.trim());
    return {
      title: document.title, managed, last, sections,
      publishBtn: btn.find(t => /^Publish \d+ changes?$/.test(t)) || null,
      sendBtn: btn.find(t => /^(Send|Submit) \d+ changes? for review$/.test(t)) || null,
      rejected: /Some recent changes were rejected/.test(text),
    };
  }, SECTIONS);
}

async function clickAndConfirm(page, buttonText, confirmRe) {
  await page.getByRole('button', { name: buttonText, exact: true }).click();
  // a confirmation dialog follows ("Publish changes?" / "Send N changes for review?")
  const dlg = page.locator('[role="dialog"]:visible');
  const confirm = dlg.getByRole('button', { name: confirmRe }).first();
  const restart = dlg.getByRole('button', { name: /^Restart review$/ }).first();
  await Promise.race([confirm.waitFor({ state: 'visible', timeout: 30000 }), restart.waitFor({ state: 'visible', timeout: 30000 })]);
  // an earlier submission is still being reviewed: sending now cancels and restarts that review
  if (await restart.isVisible().catch(() => false)) {
    if (!RESTART) { await dlg.getByRole('button', { name: /^Cancel$/ }).first().click().catch(() => {}); const e = new Error('a review is already in progress; sending now restarts it (adds waiting time). Re-run with --restart-review to do so'); e.restartNeeded = true; throw e; }
    await restart.click();
    await page.locator('[role="dialog"]:visible').first().waitFor({ state: 'hidden', timeout: 60000 }).catch(() => {});
    if (await confirm.isVisible().catch(() => false)) await confirm.click();
  } else await confirm.click();
  await page.locator('[role="dialog"]:visible').first().waitFor({ state: 'hidden', timeout: 60000 }).catch(() => {});
  // success = the action button is gone from the page
  await page.waitForFunction((t) => ![...document.querySelectorAll('button,[role="button"]')].some(b => b.offsetParent !== null && b.innerText.trim() === t),
    buttonText, { timeout: 90000 }).catch(() => { throw new Error('"' + buttonText + '" is still on the page after confirming'); });
}

const mainText = page => page.evaluate(() => (document.querySelector('main') || document.body).innerText);
const between = (t, a, b) => { const i = t.indexOf(a); if (i < 0) return ''; const j = b ? t.indexOf(b, i + a.length) : -1; return t.slice(i + a.length, j < 0 ? undefined : j); };
const clean = t => t.split('\n').map(s => s.trim()).filter(l => l && !/^[a-z]+(_[a-z]+)*$/.test(l));

// Policy status page: every issue row opens a details page with the evidence
async function readIssues(page, dev, appId) {
  const list = `${BASE}/${dev}/app/${appId}/policy-center`;
  await goto(page, list);
  await page.waitForFunction(() => /Policy issues|no policy issues|Policy status/i.test(document.body.innerText), null, { timeout: 60000 });
  await page.waitForTimeout(4000);
  const rows = page.locator('i:visible', { hasText: /^arrow_right_alt$/ });
  const n = await rows.count();
  const issues = [];
  for (let i = 0; i < n; i++) {
    if (i) { await goto(page, list); await page.waitForTimeout(4000); }
    const row = page.locator('i:visible', { hasText: /^arrow_right_alt$/ }).nth(i);
    const rowText = clean(await row.evaluate(e => { let r = e; for (let k = 0; k < 10 && r.parentElement && r.innerText.split('\n').filter(Boolean).length < 3; k++) r = r.parentElement; return r.innerText; }));
    await row.click();
    await page.waitForURL(/policy-center\/issues\/\d+/, { timeout: 30000 }).catch(() => {});
    await page.waitForFunction(() => /Issue details/.test(document.body.innerText), null, { timeout: 45000 }).catch(() => {});
    await page.waitForTimeout(2000);
    const t = await mainText(page);
    issues.push({
      url: page.url().replace('/u/0/', '/'),
      summary: rowText.join(' · '),
      title: clean(between(t, 'Issue details', 'The way'))[0] || clean(between(t, 'Issue details'))[0] || '',
      explanation: clean(between(t, 'Issue details', 'Where this issue was found')).slice(1, 3).join(' '),
      evidence: clean(between(t, 'Evidence', 'How to fix')).filter(l => !/^Go to /.test(l)),
      howToFix: clean(between(t, 'How to fix', 'Option 1'))[0] || '',
      enforcement: clean(between(t, 'Enforced on', 'Related resources')).filter(l => !/^Error,/.test(l)).join(' '),
      liveVersion: /Previous version available on Google Play/.test(t) ? 'previous version still live' : '',
    });
  }
  return issues;
}

async function dataSafetyExport(page, dev, appId, out) {
  await goto(page, `${BASE}/${dev}/app/${appId}/app-content/data-privacy-security`);
  const btn = page.getByRole('button', { name: 'Export to CSV' }).first();
  await btn.waitFor({ timeout: 60000 });
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), btn.click()]);
  await dl.saveAs(out);
  return out;
}

// ---- Data safety CSV (Play Console export format) ----
function csvParse(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const csvCell = v => /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;

function applyPreset(inFile, presetName, outFile) {
  const presetPath = fs.existsSync(presetName) ? presetName : path.join(__dirname, 'presets', presetName + '.json');
  if (!fs.existsSync(presetPath)) die('preset not found: ' + presetPath);
  const preset = JSON.parse(fs.readFileSync(presetPath, 'utf8'));
  const rows = csvParse(fs.readFileSync(inFile, 'utf8'));
  const head = rows.shift();
  const set = (r, v) => { r[2] = v; };
  const changes = [];
  for (const r of rows) {
    const [q, resp] = r, before = r[2];
    if (q in (preset.answers || {})) {
      const a = preset.answers[q];
      if (Array.isArray(a)) set(r, a.includes(resp) ? 'true' : (r[3] === 'MULTIPLE_CHOICE' || r[3] === 'SINGLE_CHOICE' ? '' : r[2]));
      else if (!resp) set(r, String(a));
    }
    if (q === 'PSL_DATA_TYPES_' + q.slice(15) && resp && preset.dataTypes) set(r, resp in preset.dataTypes ? 'true' : '');
    const m = q.match(/^PSL_DATA_USAGE_RESPONSES:([A-Z_]+):(.+)$/);
    if (m) {
      const dt = preset.dataTypes[m[1]];
      if (!dt) set(r, '');
      else if (m[2] === 'PSL_DATA_USAGE_COLLECTION_AND_SHARING') set(r, (resp === 'PSL_DATA_USAGE_ONLY_COLLECTED' && dt.collected) || (resp === 'PSL_DATA_USAGE_ONLY_SHARED' && dt.shared) ? 'true' : '');
      else if (m[2] === 'PSL_DATA_USAGE_EPHEMERAL') set(r, String(!!dt.ephemeral));
      else if (m[2] === 'DATA_USAGE_USER_CONTROL') set(r, (resp === 'PSL_DATA_USAGE_USER_CONTROL_REQUIRED') === !!dt.required ? 'true' : '');
      else if (m[2] === 'DATA_USAGE_COLLECTION_PURPOSE') set(r, dt.collected && dt.purposes.includes(resp) ? 'true' : '');
      else if (m[2] === 'DATA_USAGE_SHARING_PURPOSE') set(r, dt.shared && (dt.sharePurposes || dt.purposes).includes(resp) ? 'true' : '');
    }
    if (r[2] !== before) changes.push(`${before || '∅'} → ${r[2] || '∅'}  ${r[4]}`);
  }
  fs.writeFileSync(outFile, [head, ...rows].map(r => r.map(csvCell).join(',')).join('\n') + '\n');
  return { changes, description: preset.description };
}

// Play Console "Create app" (no API for this). Declarations are only ticked with --accept-declarations.
async function createApp(page, dev) {
  if (!NAME || !PACKAGE) die('usage: create --name "App name" --package com.example.app [--lang en-GB] [--game] [--paid] --accept-declarations [--dry-run]');
  if ([...NAME].length > 30) die(`app name is ${[...NAME].length} characters, max 30`);
  if (!/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(PACKAGE)) die('invalid package name ' + PACKAGE);
  const apps = await appMap(page, dev);
  if (apps[PACKAGE]) die(`${PACKAGE} already exists in Play Console as "${apps[PACKAGE].name}"`);
  await goto(page, `${BASE}/${dev}/create-new-app`);
  const name = page.locator('input[aria-label="App name"]'); await name.waitFor({ timeout: 60000 });
  await name.fill(NAME);
  const pkgInput = page.locator('input[aria-label="App package name"]');
  if (await pkgInput.count()) {
    await pkgInput.fill(PACKAGE);
    const chk = page.getByRole('button', { name: 'Check availability' });
    if (await chk.count()) {
      await chk.click(); await page.waitForTimeout(4000);
      const msg = await page.evaluate(() => { const i = document.querySelector('input[aria-label="App package name"]'); let e = i; for (let k = 0; k < 6 && e; k++) e = e.parentElement; return e ? e.innerText : ''; });
      const line = msg.split('\n').map(s => s.trim()).find(l => /availab|already|in use|invalid|taken|can't|cannot/i.test(l) && !/^Check availability$/.test(l));
      log('  package check: ' + (line || '(no message)'));
      if (line && /not available|already|in use|taken|invalid|can't|cannot/i.test(line)) throw new Error('package name not available: ' + line);
    }
  }
  const lang = LANG || 'en-GB';
  const dd = page.locator('material-dropdown-select').first();
  if (!(await dd.innerText()).includes('– ' + lang)) {
    await dd.click();
    const items = page.locator('[role="option"]:visible');
    await items.first().waitFor({ timeout: 15000 });
    const texts = (await items.allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim());
    const idx = texts.findIndex(t => t.endsWith('– ' + lang));
    if (idx < 0) throw new Error(`default language ${lang} not in the list (e.g. ${texts.slice(0, 3).join(', ')} ...)`);
    await items.nth(idx).click(); await page.waitForTimeout(500);
  }
  const radio = async label => page.locator('material-radio').filter({ hasText: new RegExp('^\\s*' + label + '\\s*$') }).first().click();
  await radio(GAME ? 'Game' : 'App');
  await radio(PAID ? 'Paid' : 'Free');
  const decl = page.locator('material-checkbox');
  const declTexts = await decl.allInnerTexts();
  if (!ACCEPT) {
    log('  declarations not accepted. Read them and re-run with --accept-declarations:');
    declTexts.forEach(t => log('   - ' + t.replace(/\s+/g, ' ').trim()));
    await page.screenshot({ path: path.join(CONF_DIR, 'create-form.png'), fullPage: true });
    die('stopped before creating (form preview: ' + path.join(CONF_DIR, 'create-form.png') + ')', 4);
  }
  for (let i = 0; i < await decl.count(); i++) {
    // click the checkbox itself: the declaration text contains links that would open other pages
    const box = decl.nth(i).locator('input[type="checkbox"]');
    // the tick box sits at the top-left corner of the material-checkbox; the links are further right
    if (!(await box.isChecked())) await decl.nth(i).click({ position: { x: 10, y: 10 } });
    if (!(await box.isChecked())) await box.evaluate(e => e.click());
    if (!(await box.isChecked())) throw new Error('could not tick declaration: ' + declTexts[i].split('\n')[0]);
  }
  const chosen = await page.evaluate(() => [...document.querySelectorAll('material-radio')].filter(r => r.querySelector('input')?.checked).map(r => r.innerText.trim()));
  log('  selected: ' + chosen.join(', ') + ' · language ' + (await dd.innerText()).replace(/arrow_drop_down/, '').trim() + ' · declarations ticked');
  const summary = `"${NAME}" ${PACKAGE} · ${lang} · ${GAME ? 'game' : 'app'} · ${PAID ? 'paid' : 'free'}`;
  if (DRY) {
    await page.locator('material-checkbox').first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(CONF_DIR, 'create-form.png') });
    log(`  dry run: form filled for ${summary}, not submitted (preview: ${path.join(CONF_DIR, 'create-form.png')})`);
    return { dryRun: true };
  }
  const create = page.locator('material-button, button').filter({ hasText: /^\s*Create app\s*$/ }).last();
  await create.click();
  await page.waitForURL(/\/app\/\d+\//, { timeout: 90000 }).catch(async () => {
    const shot = path.join(CONF_DIR, 'error-create.png'); await page.screenshot({ path: shot, fullPage: true });
    const err = (await page.evaluate(() => document.body.innerText)).split('\n').find(l => /error|already|not available|invalid|required/i.test(l));
    throw new Error('app was not created' + (err ? ': ' + err.trim() : '') + ' (screenshot ' + shot + ')');
  });
  const id = page.url().match(/\/app\/(\d+)/)[1];
  conf.apps = { ...(conf.apps || {}), [PACKAGE]: { id, name: NAME } }; save();
  log(`  ✓ created ${summary}\n    ${page.url().replace('/u/0/', '/')}`);
  const email = await accountEmail(page);
  const r = spawnSync('gpc', ['-a', PACKAGE, 'apps', 'update', '--email', email], { encoding: 'utf8' });
  log(r.status === 0 ? `  ✓ contact e-mail set to ${email}` : `  ! could not set contact e-mail (run: gpc -a ${PACKAGE} apps update --email ${email})`);
  return { id };
}

async function main() {
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') return usage();
  if (cmd === 'login') return login(pkgs[0]);
  if (cmd === 'listing') return require('./listing')(RAW, { log, die, DRY });
  if (cmd === 'data-safety-preset') {
    if (pkgs.length !== 1 || !PRESET) die('usage: data-safety-preset <in.csv> --preset <name> [--out file.csv]');
    const out = OUT || pkgs[0].replace(/\.csv$/, '') + '.' + path.basename(PRESET, '.json') + '.csv';
    const { changes, description } = applyPreset(pkgs[0], PRESET, out);
    log(`preset: ${description}\n${changes.length} answers changed:`); changes.forEach(c => log('  ' + c));
    log(`written: ${path.resolve(out)}`);
    return;
  }
  if (cmd === 'data-safety-update') {
    if (pkgs.length !== 1 || !FILE) die('usage: data-safety-update <pkg> --file file.csv');
    const args = ['data-safety', 'update', '--app', pkgs[0], '--file', FILE]; if (DRY) args.push('--dry-run');
    log('gpc ' + args.join(' '));
    const rc = await new Promise(res => spawn('gpc', args, { stdio: 'inherit' }).on('exit', res));
    process.exit(rc);
  }
  if (cmd === 'release') {
    if (pkgs.length !== 1 || !AAB) die('usage: release <pkg> --aab app.aab [--mapping m.txt] [--tracks internal,alpha,beta,production] [--release-status draft|completed] [--dry-run]');
    const pkg = pkgs[0], aab = path.resolve(AAB);
    if (!fs.existsSync(aab)) die('no such file ' + aab);
    // guard: never ship Google's sample AdMob IDs
    const TEST = 'ca-app-pub-3940256099942544';
    const man = spawnSync('unzip', ['-p', aab, 'base/manifest/AndroidManifest.xml'], { encoding: 'latin1', maxBuffer: 1 << 26 });
    if (man.status !== 0) die('cannot read the manifest inside ' + aab);
    if (man.stdout.includes(TEST)) die(`${path.basename(aab)} uses the AdMob TEST app ID in its manifest; build with the real IDs (admob.properties)`);
    const appId = (man.stdout.match(/ca-app-pub-\d+~\d+/) || [])[0];
    const pkgInAab = (man.stdout.match(new RegExp(pkg.replace(/\./g, '\\.'))) || [])[0];
    if (!pkgInAab) die(`${path.basename(aab)} is not ${pkg}`);
    log(`■ release ${pkg}${DRY ? ' (dry run)' : ''}: ${path.basename(aab)}${appId ? ' · AdMob ' + appId : ' · no AdMob app ID in manifest'}`);
    const tracks = (TRACKS || 'internal,alpha,beta,production').split(',').map(t => t.trim());
    // a never-published app only accepts draft releases outside internal testing
    const st = RSTATUS || null;
    const run = (args) => { if (DRY) args.push('--dry-run'); const r = spawnSync('gpc', ['-a', pkg, ...args, '--yes'], { encoding: 'utf8' }); const out = (r.stdout + r.stderr).split('\n').filter(l => l && !/ConcurrentEdit|trace-warnings|^\s*$/.test(l)); return { ok: r.status === 0, out }; };
    const first = tracks[0];
    // release notes: --notes notes.json or store/<pkg>/release-notes.json ({"en-GB": "...", "id": "..."})
    const nf = NOTES || path.join(__dirname, 'store', pkg, 'release-notes.json');
    let notesDir = null;
    if (fs.existsSync(nf)) {
      const notes = JSON.parse(fs.readFileSync(nf, 'utf8'));
      notesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpc-notes-'));
      for (const [l, t] of Object.entries(notes)) { if (t.length > 500) die(`release notes ${l} are ${t.length} chars (max 500)`); fs.writeFileSync(path.join(notesDir, l + '.txt'), t.trim()); }
      log(`  release notes: ${Object.keys(notes).join(', ')} (${path.relative(process.cwd(), nf) || nf})`);
    } else if (NOTES) die('notes file not found: ' + NOTES);
    const up = ['releases', 'upload', aab, '--track', first]; if (MAPPING) up.push('--mapping', path.resolve(MAPPING)); if (notesDir) up.push('--notes-dir', notesDir); if (st || first !== 'internal') up.push('--status', st || 'draft');
    let r = run(up); r.out.slice(-4).forEach(l => log('  ' + l));
    if (!r.ok) die('upload failed', 2);
    // versionCode: from the upload output, else --version-code
    let code = ((r.out.join('\n').match(/version ?code\D{0,20}(\d+)/i) || [])[1]) || VCODE;
    if (!code && !DRY) {
      // newer gpc prints a table without "versionCode": read the highest code on the first track instead
      const st = spawnSync('gpc', ['-a', pkg, 'releases', 'status', '-j'], { encoding: 'utf8' });
      try { const rel = JSON.parse(st.stdout).filter(x => x.track === first).flatMap(x => x.versionCodes || []).map(Number); if (rel.length) code = String(Math.max(...rel)); } catch (e) { /* fall through to the manual hint */ }
    }
    for (const t of tracks.slice(1)) {
      if (!code) { log(`  ! versionCode unknown; assign manually: gpc -a ${pkg} releases assign <versionCode> --track ${t} --status draft --yes`); continue; }
      // with notes: promote from the first track and copy its notes (gpc cannot set notes on an assign)
      r = notesDir ? run(['releases', 'promote', '--from', first, '--to', t, '--copy-notes-from', first, '--status', st || 'draft'])
                   : run(['releases', 'assign', String(code), '--track', t, '--status', st || 'draft']);
      log(`  ${r.ok ? '✓' : '✗'} ${t}: ${r.out.slice(-1)[0] || ''}`);
    }
    process.exit(0);
  }
  if (cmd === 'setup-status') {
    if (pkgs.length !== 1) die('usage: setup-status <pkg>');
    const { ctx, page } = await open();
    try {
      const dev = await developerId(page); const apps = await appMap(page, dev); const app = apps[pkgs[0]];
      if (!app) die(pkgs[0] + ' not found in Play Console (try --refresh)');
      const base = `${BASE}/${dev}/app/${app.id}`;
      await goto(page, base + '/app-dashboard');
      // released apps show no setup checklist, only the overview cards
      await page.waitForFunction(() => /complete|Set up your app|Publish your app|Latest production release|Publishing overview/.test(document.body.innerText), null, { timeout: 60000 }).catch(() => {});
      await page.waitForTimeout(3000);
      for (let i = 0; i < 8; i++) { const v = page.getByText(/^\s*View tasks\s*$/).first(); if (!(await v.count())) break; await v.click().catch(() => {}); await page.waitForTimeout(700); }
      const lines = clean(await mainText(page));
      const struck = new Set(await page.evaluate(() => [...document.querySelectorAll('body *')].filter(e => e.children.length === 0 && e.offsetParent && getComputedStyle(e).textDecorationLine.includes('line-through')).map(e => e.innerText.trim())));
      // completed tasks are hidden or struck through; group headers ("Create and roll out a release") are not tasks
      const groupHdr = /^(Set up your (closed|open) test track|Create and roll out a release|Select testers and countries)$/;
      const heads = ['Set up your app', 'Release your app early for internal testing without review', 'Test your app with a larger group of testers that you control', 'Let anyone sign up to test your app on Google Play', 'Create and publish a release'];
      const label = { 'Set up your app': 'App setup', 'Release your app early for internal testing without review': 'Internal testing', 'Test your app with a larger group of testers that you control': 'Closed testing', 'Let anyone sign up to test your app on Google Play': 'Open testing', 'Create and publish a release': 'Production' };
      log(`■ ${app.name} (${pkgs[0]}) setup`);
      const out = { pkg: pkgs[0], name: app.name, sections: [] };
      if (!lines.includes('Set up your app')) { log('  App setup: ✓ done (app content, store listing, store settings)'); out.sections.push({ name: 'App setup', progress: 'done', done: [], todo: [] }); }
      for (const hd of heads) {
        const i = lines.indexOf(hd); if (i < 0) continue;
        const rest = lines.slice(i + 1);
        const end = rest.findIndex(l => heads.includes(l) || /^(Build excitement|Publish your app on Google Play)/.test(l));
        const block = rest.slice(0, end < 0 ? undefined : end);
        const prog = block.find(l => /\d+ of \d+ complete|Complete the initial setup tasks first/.test(l)) || '';
        const tasks = block.filter(l => !/complete|^Hide tasks$|^View tasks$|^(With|Share|Publish|Release|Test|Let|Provide|Let us)/.test(l) && l.length < 60 && !groupHdr.test(l));
        const todo = tasks.filter(l => !struck.has(l)), done = tasks.filter(l => struck.has(l));
        log(`  ${label[hd]}: ${prog}`);
        if (done.length) log('    done: ' + done.join(' · '));
        if (todo.length) log((done.length ? '    to do: ' : '    tasks: ') + todo.join(' · '));
        out.sections.push({ name: label[hd], progress: prog, done, todo });
      }
      if (JSONOUT) console.log(JSON.stringify(out, null, 2));
    } finally { await ctx.close(); }
    process.exit(0);
  }
  if (cmd === 'track-setup') {
    if (pkgs.length !== 1) die('usage: track-setup <pkg> --track internal|alpha|beta|production [--countries all|ID,US] [--testers "list"] [--dry-run]');
    const { ctx, page } = await open();
    try {
      const dev = await developerId(page); const apps = await appMap(page, dev); const app = apps[pkgs[0]];
      if (!app) die(pkgs[0] + ' not found in Play Console (try --refresh)');
      await require('./tracks')({ log, DRY, CONF_DIR, goto })(pkgs[0], { page, base: `${BASE}/${dev}/app/${app.id}`, track: TRACK, countries: COUNTRIES, testers: TESTERS });
    } catch (e) { const f = path.join(CONF_DIR, 'error-track-setup.png'); await page.screenshot({ path: f }).catch(() => {}); die(e.message.split('\n')[0] + ` (screenshot ${f})`, 2); }
    finally { await ctx.close(); }
    process.exit(0);
  }
  if (cmd === 'rollout') {
    if (pkgs.length !== 1) die('usage: rollout <pkg> [--tracks alpha,beta,production] [--notes notes.json] [--dry-run]');
    let notes = null;
    const nf = NOTES || path.join(__dirname, 'store', pkgs[0], 'release-notes.json');
    if (fs.existsSync(nf)) notes = JSON.parse(fs.readFileSync(nf, 'utf8')); else if (NOTES) die('notes file not found: ' + NOTES);
    const { ctx, page } = await open();
    let rc = 0;
    try {
      const dev = await developerId(page); const apps = await appMap(page, dev); const app = apps[pkgs[0]];
      if (!app) die(pkgs[0] + ' not found in Play Console (try --refresh)');
      const ts = require('./tracks')({ log, DRY, CONF_DIR, goto });
      log(`■ ${pkgs[0]} rollout${DRY ? ' (dry run)' : ''}${notes ? '' : ' (no release notes file)'}`);
      for (const t of (TRACKS || 'alpha,beta,production').split(',')) {
        try { await ts.rollout(pkgs[0], { page, base: `${BASE}/${dev}/app/${app.id}`, track: t.trim(), notes }); }
        catch (e) { rc = 2; const f = path.join(CONF_DIR, `error-rollout-${t}.png`); await page.screenshot({ path: f, fullPage: true }).catch(() => {}); log(`    ✗ ${e.message.split('\n')[0]} (screenshot ${f})`); }
      }
    } finally { await ctx.close(); }
    process.exit(rc);
  }
  if (cmd === 'admob') {
    const sub = pkgs.shift();
    const { ctx, page } = await open();
    try {
      const r = await require('./admob')({ log, die, DRY })(sub, { key: pkgs[0], pkg: PACKAGE || (sub === 'create-app' ? pkgs[0] : null), name: NAME,
        unlisted: UNLISTED, formats: FORMATS, prefix: PREFIX, out: OUT }, { page });
      if (JSONOUT) console.log(JSON.stringify(r, null, 2));
    } catch (e) { const f = path.join(CONF_DIR, 'error-admob.png'); await page.screenshot({ path: f, fullPage: true }).catch(() => {}); die(e.message.split('\n')[0] + ` (screenshot ${f})`, 2); }
    finally { await ctx.close(); }
    process.exit(0);
  }
  if (cmd === 'adsense') {
    const sub = pkgs.shift();
    const run = require('./adsense')({ log, die, DRY });
    if (sub === 'check') { const r = await run(sub, { key: pkgs[0], method: METHOD }, {}); if (JSONOUT) console.log(JSON.stringify(r, null, 2)); process.exit(r.ok ? 0 : 1); }
    const { ctx, page } = await open();
    try {
      const r = await run(sub, { key: pkgs[0], value: pkgs[1], name: NAME, type: ATYPE, out: OUT, method: METHOD }, { page });
      if (JSONOUT) console.log(JSON.stringify(r, null, 2));
    } catch (e) { const f = path.join(CONF_DIR, 'error-adsense.png'); await page.screenshot({ path: f, fullPage: true }).catch(() => {}); die(e.message.split('\n')[0] + ` (screenshot ${f})`, 2); }
    finally { await ctx.close(); }
    process.exit(0);
  }
  if (cmd === 'search') {
    const sub = pkgs.shift();
    const { ctx, page } = await open();
    try {
      const r = await require('./search')({ log, die, DRY })(sub, { key: pkgs[0] }, { page });
      if (JSONOUT) console.log(JSON.stringify(r, null, 2));
    } catch (e) { const f = path.join(CONF_DIR, 'error-search.png'); await page.screenshot({ path: f, fullPage: true }).catch(() => {}); die(e.message.split('\n')[0] + ` (screenshot ${f})`, 2); }
    finally { await ctx.close(); }
    process.exit(0);
  }
  if (cmd === 'cf') {
    const sub = pkgs.shift();
    try {
      const r = await require('./cloudflare')({ log, die, CONF_DIR })(sub, { key: pkgs[0], path: CPATH, ua: CUA, hours: CHOURS });
      if (JSONOUT) console.log(JSON.stringify(r, null, 2));
    } catch (e) { die(e.message.split('\n')[0], 2); }
    process.exit(0);
  }
  if (cmd === 'threads') {
    const sub = pkgs.shift();
    try {
      const r = await require('./threads')({ log, die, DRY, CONF_DIR })(sub, { key: pkgs[0], text: TTEXT, image: TIMAGE, video: TVIDEO, link: TLINK, replyControl: TREPLY, at: TAT, code: TCODE, state: TSTATE, limit: TLIMIT, firstReply: TFIRST, topic: TTOPIC, unhide: TUNHIDE, force: TFORCE });
      if (JSONOUT) console.log(JSON.stringify(r, null, 2));
    } catch (e) { die(e.message.split('\n')[0], e.expired ? 3 : 2); }
    process.exit(0);
  }
  if (cmd === 'gcp') {
    const sub = pkgs.shift();
    try {
      const r = await require('./gcp')({ log, die, DRY })(sub, { key: pkgs[0], project: GPROJECT, name: NAME, firebase: GFIREBASE, package: PACKAGE, keyHash: KEYHASH, out: OUT, limit: TLIMIT, path: CPATH, hours: CHOURS, severity: GSEVERITY, topic: TTOPIC, device: GDEVICE, title: GTITLE, text: TTEXT, data: GDATA });
      if (JSONOUT) console.log(JSON.stringify(r, null, 2));
    } catch (e) { die(e.message.split('\n')[0], 2); }
    process.exit(0);
  }
  if (cmd === 'aistudio') {
    const sub = pkgs.shift();
    try {
      const r = await require('./aistudio')({ log, die, DRY })(sub, { key: pkgs[0], project: GPROJECT, name: NAME, services: GSERVICES, days: GDAYS });
      if (JSONOUT) console.log(JSON.stringify(r, null, 2));
    } catch (e) { die(e.message.split('\n')[0], 2); }
    process.exit(0);
  }
  if (cmd === 'fb') {
    const sub = pkgs.shift();
    const run = require('./fb')({ log, die, DRY, HEADED, CONF_DIR });
    const a = { app: FBAPP, page: FBPAGE, from: FROM, minViews: MINVIEWS, max: MAX, key: pkgs[0], arg: pkgs[1], name: NAME, url: FURL, rules: FRULES, every: FEVERY, group: FGROUP, reel: FREEL };
    const b = sub === 'token' ? await open() : {};
    try {
      const r = await run(sub, a, { page: b.page });
      if (JSONOUT) console.log(JSON.stringify(r, null, 2));
    } catch (e) {
      if (b.page) { const f = path.join(CONF_DIR, 'error-fb.png'); await b.page.screenshot({ path: f, fullPage: true }).catch(() => {}); }
      die(e.message.split('\n')[0], 2);
    } finally { if (b.ctx) await b.ctx.close(); }
    process.exit(0);
  }
  if (cmd === 'meta') {
    const sub = pkgs.shift();
    const { ctx, page } = await open();
    try {
      const r = await require('./meta')({ log, die, DRY, HEADED })(sub, { key: pkgs[0], value: pkgs[1], name: NAME, email: EMAIL, useCase: USECASE, business: BUSINESS, privacyUrl: PRIVACY, termsUrl: TERMS, deletionUrl: DELETION, category: CATEGORY, icon: ICON, package: PACKAGE, className: CLASS, keyHash: KEYHASH }, { page });
      if (JSONOUT) console.log(JSON.stringify(r, null, 2));
    } catch (e) { const f = path.join(CONF_DIR, 'error-meta.png'); await page.screenshot({ path: f, fullPage: true }).catch(() => {}); die(e.message.split('\n')[0] + ` (screenshot ${f})`, 2); }
    finally { await ctx.close(); }
    process.exit(0);
  }
  if (cmd === 'app-content') {
    if (pkgs.length !== 1) die('usage: app-content <pkg> --file declarations.json [--only a,b] [--dry-run] | --status');
    const { ctx, page } = await open();
    let rc = 0;
    try {
      const dev = await developerId(page); const apps = await appMap(page, dev); const app = apps[pkgs[0]];
      if (!app) die(pkgs[0] + ' not found in Play Console (try --refresh)');
      const base = `${BASE}/${dev}/app/${app.id}`;
      const run = require('./appcontent')({ log, die, DRY, CONF_DIR, BASE, goto, accountEmail, applyPreset,
        dataSafetyExport: (pg, _b, out) => dataSafetyExport(pg, dev, app.id, out) });
      const r = await run(pkgs[0], { page, base, file: FILE && path.resolve(FILE), only: ONLY, status: STATUS, scan: SCAN });
      if (r.failed && r.failed.length) rc = 2;
      if (JSONOUT) console.log(JSON.stringify(r));
    } catch (e) { die(e.message.split('\n')[0], 2); }
    finally { await ctx.close(); }
    process.exit(rc);
  }
  if (cmd === 'contact-email') {
    if (!pkgs.length) die('usage: contact-email <pkg...> [--email e]');
    let email = EMAIL || conf.email;
    if (!email) { const { ctx, page } = await open(); try { await developerId(page); email = await accountEmail(page); } finally { await ctx.close(); } }
    let rc = 0;
    for (const p of pkgs) {
      const args = ['-a', p, 'apps', 'update', '--email', email]; if (DRY) args.push('--dry-run');
      const r = spawnSync('gpc', args, { encoding: 'utf8' });
      log(r.status === 0 ? `✓ ${p}: contact e-mail ${email}${DRY ? ' (dry run)' : ''}` : `✗ ${p}: ${(r.stderr || r.stdout).split('\n').find(l => /Error/.test(l)) || 'failed'}`);
      rc = rc || r.status;
    }
    process.exit(rc);
  }
  if (cmd === 'create') {
    const { ctx, page } = await open();
    try { const dev = await developerId(page); log(`■ create app${DRY ? ' (dry run)' : ''}`); const r = await createApp(page, dev); if (JSONOUT) console.log(JSON.stringify(r)); }
    catch (e) { die(e.message.split('\n')[0], 2); }
    finally { await ctx.close(); }
    return;
  }
  let MANAGED = null;
  if (cmd === 'managed') { MANAGED = pkgs.shift(); if (!['on', 'off'].includes(MANAGED)) die('usage: gpc-cli managed on|off [pkg...|--all]'); }
  if (!['status', 'publish', 'send-review', 'issues', 'data-safety-export', 'managed'].includes(cmd)) { usage(); die('unknown command ' + cmd); }
  if (cmd === 'data-safety-export' && pkgs.length !== 1) die('usage: data-safety-export <pkg> [--out file.csv]');
  if (cmd !== 'status' && !ALL && !pkgs.length) die(cmd + ': name the packages or pass --all');

  const { ctx, page } = await open();
  const results = [];
  try {
    const dev = await developerId(page);
    const apps = await appMap(page, dev);
    const targets = pkgs.length ? pkgs : Object.keys(apps).sort();
    for (const pkg of targets) {
      const app = apps[pkg];
      if (!app) { results.push({ pkg, error: 'not found in Play Console (try --refresh)' }); log(`✗ ${pkg}: not found (try --refresh)`); continue; }
      const r = { pkg, name: app.name };
      try {
        if (cmd === 'issues') {
          r.issues = await readIssues(page, dev, app.id);
          if (r.issues.length || pkgs.length) log(`\n■ ${app.name} (${pkg}) · ${r.issues.length} policy issue(s)`);
          for (const x of r.issues) {
            log(`  ! ${x.title}\n    ${x.summary}`);
            if (x.evidence.length) log('    evidence: ' + x.evidence.join(' | '));
            if (x.howToFix) log('    fix: ' + x.howToFix);
            if (x.liveVersion || x.enforcement) log(`    ${[x.liveVersion, x.enforcement && 'enforced ' + x.enforcement].filter(Boolean).join(', ')}`);
            log('    ' + x.url);
          }
          results.push(r); continue;
        }
        if (cmd === 'data-safety-export') {
          const out = path.resolve(OUT || `data-safety-${pkg}.csv`);
          await dataSafetyExport(page, dev, app.id, out);
          r.file = out; log(`✓ ${app.name}: Data safety exported to ${out}`);
          results.push(r); continue;
        }
        const st = await readPublishing(page, dev, app.id);
        Object.assign(r, st);
        const summary = Object.entries(st.sections).map(([k, v]) => `${k.replace('Changes ', '')}: ${v.length ? v.length + ' lines' : 'none'}`).join(' | ');
        log(`\n■ ${app.name} (${pkg}) · managed publishing ${st.managed} · last published ${st.last}`);
        for (const [k, v] of Object.entries(st.sections)) if (v.length) log(`  ${k}:\n    ` + v.join('\n    '));
        if (st.rejected) log('  ! some recent changes were rejected (see: gpc-cli issues ' + pkg + ')');
        if (!Object.values(st.sections).some(v => v.length)) log('  nothing pending');

        if (cmd !== 'status' && !st.title.includes(app.name)) throw new Error(`page title "${st.title}" does not match ${app.name}; refusing to click (run with --refresh)`);
        if (cmd === 'publish') {
          if (!st.publishBtn) { r.action = 'none'; log('  → nothing ready to publish'); }
          else if (DRY) { r.action = 'dry-run'; log(`  → would click "${st.publishBtn}"`); }
          else { await clickAndConfirm(page, st.publishBtn, /^Publish changes$/); r.action = 'published'; log(`  ✓ ${st.publishBtn}: published`); }
        }
        if (cmd === 'managed') {
          if (st.managed === MANAGED) { r.action = 'none'; log(`  → managed publishing already ${MANAGED}`); }
          else if (DRY) { r.action = 'dry-run'; log(`  → would turn managed publishing ${MANAGED}`); }
          else { await setManaged(page, MANAGED); r.action = 'managed-' + MANAGED; log(`  ✓ managed publishing ${MANAGED}`); }
        }
        if (cmd === 'send-review') {
          if (!st.sendBtn) { r.action = 'none'; log('  → nothing waiting to be sent for review'); }
          else if (DRY) { r.action = 'dry-run'; log(`  → would click "${st.sendBtn}"`); }
          else { await clickAndConfirm(page, st.sendBtn, /^(Send|Submit) changes for review$/); r.action = 'sent'; log(`  ✓ ${st.sendBtn}: sent`); }
        }
      } catch (e) {
        r.error = e.message.split('\n')[0]; log(`  ✗ ${r.error}`);
        const shot = path.join(CONF_DIR, `error-${pkg}.png`); await page.screenshot({ path: shot }).catch(() => {}); log(`    screenshot: ${shot}`);
      }
      results.push(r);
    }
  } finally { await ctx.close(); }
  if (JSONOUT) console.log(JSON.stringify(results, null, 2));
  process.exit(results.some(r => r.error) ? 2 : 0);
}

main().catch(e => die(e.stack || e.message));
