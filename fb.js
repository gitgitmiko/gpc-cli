'use strict';
// Facebook Pages through the official Graph API: Reels from the whatif-automation YouTube Shorts.
//
//   fb token --app <app-id> --headed   one-time: Graph API Explorer in a visible browser (you press "Generate Access
//                                      Token" and pick the Pages), extended to 60 days, then never-expiring Page tokens
//                                      saved in ~/.config/gpc-cli/fb-pages.json (mode 600)
//   fb pages                           Pages with a saved token
//   fb reels --page <id|name> [--from ../whatif-automation] [--min-views 2000] [--max 1] [--dry-run]
//                                      post the most viewed Shorts not posted yet as Reels (title + description as
//                                      caption); final.mp4 from runs/<run>/, else downloaded from YouTube (own channel)
//                                      posted videos are kept in ~/.config/gpc-cli/fb-reels.json
//   fb stats --page <id|name>          plays, replays, average watch time, reactions, comments, shares per Reel
//   fb recaption --page <id|name> [--dry-run]   rewrite captions of Reels already posted in the current format

const fs = require('fs'), path = require('path'), os = require('os'), { spawnSync } = require('child_process');

// Facebook caption from the YouTube title/description: hook, one or two sentences of answer, a comment question,
// the AI disclosure with the source sites, local hashtags. No #shorts, no link list (both read as a YouTube copy).
function fbCaption(title, description = '') {
  const t = String(title || '').replace(/\s*#shorts\b/gi, '').trim();
  const paras = String(description).split(/\n\s*\n/).map(x => x.trim()).filter(Boolean);
  const sentences = (paras[0] || '').split(/(?<=[.!?])\s+(?=[A-Z"“])/);
  let answer = sentences[0] || '';
  for (const x of sentences.slice(1)) { if ((answer + ' ' + x).length > 220) break; answer += ' ' + x; }
  const urls = (description.split(/Sumber:/i)[1] || '').match(/https?:\/\/[^\s)]+/g) || [];
  const site = u => { const h = new URL(u).hostname.split('.'); return h.slice(/^(co|go|ac|or)$/.test(h[h.length - 2]) ? -3 : -2).join('.'); };
  const sites = [...new Set(urls.map(site))].slice(0, 3);
  return [
    t,
    answer,
    'Punya pertanyaan "andai kereta…" lain? Tulis di komentar 👇',
    `Animasi & narasi dibuat dengan bantuan AI${sites.length ? ', fakta dicek dari ' + sites.join(', ') : ''}.`,
    '#kereta #keretaapi #faktakereta #andaikereta',
  ].filter(Boolean).join('\n\n');
}

module.exports = ({ log, die, DRY, HEADED, CONF_DIR }) => {
  const G = 'https://graph.facebook.com/v24.0';
  const PAGES = path.join(CONF_DIR, 'fb-pages.json'), POSTED = path.join(CONF_DIR, 'fb-reels.json');
  const CACHE = path.join(os.homedir(), '.cache', 'gpc-cli', 'reels');
  const read = (f, d) => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d;
  const write = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2), { mode: 0o600 });

  async function graph(method, p, params = {}, token) {
    const u = new URL(G + p), body = new URLSearchParams({ ...params, access_token: token });
    const r = method === 'GET' ? await fetch(u + '?' + body) : await fetch(u, { method, body });
    const j = await r.json();
    // never print the token: Graph errors do not echo it, the URL is not logged
    if (j.error) throw new Error(`Graph ${p}: ${j.error.message}`);
    return j;
  }

  // ---------------------------------------------------------------- token (interactive)
  async function token(page, appId) {
    if (!/^\d+$/.test(appId || '')) die('usage: fb token --app <app-id> --headed');
    if (!HEADED) die('fb token needs you to press "Generate Access Token": run it with --headed on a display (VNC)');
    // no business_management: its consent step insists on picking a business the Reels do not need
    const SCOPES = ['pages_show_list', 'pages_manage_posts', 'pages_read_engagement', 'read_insights'];
    await page.goto(`https://developers.facebook.com/tools/explorer/${appId}/?method=GET&path=me%2Faccounts&locale=en_US`, { waitUntil: 'domcontentloaded' });
    const add = page.locator('input[placeholder="Add a Permission"]').filter({ visible: true }).first();
    await add.waitFor({ timeout: 60000 });
    for (const s of SCOPES) { // Enter does not add it: the dropdown option has to be clicked
      await add.click(); await add.fill(''); await add.pressSequentially(s, { delay: 20 }); await page.waitForTimeout(1500);
      await page.getByRole('option', { name: s, exact: true }).first().click(); await page.waitForTimeout(600);
    }
    await page.keyboard.press('Escape');
    const box = page.locator('input[placeholder="Access Token"]').filter({ visible: true }).first();
    const before = await box.inputValue();
    log('  In the browser: press "Generate Access Token", continue, and pick the Page(s) to post to (waiting up to 10 minutes)');
    const end = Date.now() + 600000; let short = '';
    while (Date.now() < end) { short = await box.inputValue().catch(() => ''); if (short && short !== before) break; await page.waitForTimeout(2000); }
    if (!short || short === before) throw new Error('no access token was generated');
    const perms = (await graph('GET', '/me/permissions', {}, short)).data.filter(p => p.status === 'granted').map(p => p.permission);
    const miss = SCOPES.filter(s => !perms.includes(s));
    if (miss.length) throw new Error('not granted: ' + miss.join(', '));
    // 60-day user token from the Access Token Debugger (no app secret needed); Page tokens made from it do not expire
    await page.goto('https://developers.facebook.com/tools/debug/accesstoken/?locale=en_US&access_token=' + encodeURIComponent(short), { waitUntil: 'domcontentloaded' });
    const ext = page.getByRole('button', { name: /Extend Access Token/ }).first();
    await ext.waitFor({ timeout: 60000 }); await ext.click();
    log('  (if Facebook asks for your password, type it in the browser)');
    let long = '';
    const end2 = Date.now() + 300000;
    while (Date.now() < end2) { long = ((await page.evaluate(() => document.body.innerText)).match(/EAA[A-Za-z0-9]{80,}/g) || []).find(t => t !== short) || ''; if (long) break; await page.waitForTimeout(2000); }
    if (!long) throw new Error('could not extend the token');
    let pages = (await graph('GET', '/me/accounts', { fields: 'id,name,access_token', limit: '100' }, long)).data;
    if (!pages.length) { // new-experience Pages are often missing from /me/accounts: take the granted Page IDs instead
      const ids = [...new Set(((await graph('GET', '/debug_token', { input_token: long }, long)).data.granular_scopes || [])
        .filter(g => g.scope === 'pages_manage_posts').flatMap(g => g.target_ids || []))];
      pages = await Promise.all(ids.map(i => graph('GET', '/' + i, { fields: 'id,name,access_token' }, long)));
    }
    if (!pages.length) throw new Error('no Pages were granted to the app');
    const saved = read(PAGES, {});
    for (const p of pages) { saved[p.id] = { name: p.name, token: p.access_token, at: new Date().toISOString(), app: appId }; log(`  ✓ ${p.id}  ${p.name}`); }
    write(PAGES, saved);
    log(`  saved to ${PAGES}`);
    return pages.map(p => ({ id: p.id, name: p.name }));
  }

  function pageFor(key) {
    const saved = read(PAGES, {});
    const id = Object.keys(saved).find(i => i === key || saved[i].name.toLowerCase() === String(key || '').toLowerCase());
    if (!id) die(`no saved token for Page "${key}" (have: ${Object.entries(saved).map(([i, p]) => `${i} ${p.name}`).join(', ') || 'none'}; run fb token)`);
    return { id, ...saved[id] };
  }

  // ---------------------------------------------------------------- reels
  function candidates(from, minViews) {
    const vids = JSON.parse(fs.readFileSync(path.join(from, 'data', 'analytics', 'videos.json'), 'utf8')).videos;
    const posted = read(POSTED, {});
    const meta = runMeta(from);
    return vids.filter(v => v.views > minViews && !posted[v.video]).sort((a, b) => b.views - a.views)
      .map(v => ({ ...v, meta: meta[v.run] || {} }));
  }

  // title/description per run from data/whatif.db (sqlite3 CLI or python, whichever exists)
  function runMeta(from) {
    const db = path.join(from, 'data', 'whatif.db');
    const r = spawnSync('python3', ['-I', '-c', 'import sqlite3,json,sys;c=sqlite3.connect(sys.argv[1]);print(json.dumps({i:json.loads(d or "{}") for i,d in c.execute("select id,data from runs")}))', db], { encoding: 'utf8', maxBuffer: 1 << 26 });
    if (r.status !== 0) die('cannot read ' + db + ': ' + r.stderr);
    return JSON.parse(r.stdout);
  }

  function videoFile(from, v) {
    const local = path.join(from, 'runs', v.run, 'final.mp4');
    if (fs.existsSync(local)) return local;
    fs.mkdirSync(CACHE, { recursive: true });
    const out = path.join(CACHE, v.video + '.mp4');
    if (fs.existsSync(out)) return out;
    const ytdlp = [path.join(from, '.venv', 'bin', 'yt-dlp'), 'yt-dlp'].find(p => p === 'yt-dlp' || fs.existsSync(p));
    log(`  downloading ${v.video} from YouTube`);
    const r = spawnSync(ytdlp, ['-q', '--no-warnings', '-f', 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b', '--merge-output-format', 'mp4', '-o', out, `https://www.youtube.com/shorts/${v.video}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status !== 0 || !fs.existsSync(out)) throw new Error(`yt-dlp failed for ${v.video}: ${(r.stderr || '').trim().split('\n').pop()}`);
    return out;
  }

  // Reels upload: start -> binary to rupload.facebook.com -> finish (published)
  async function postReel(p, file, caption) {
    const start = await graph('POST', `/${p.id}/video_reels`, { upload_phase: 'start' }, p.token);
    const size = fs.statSync(file).size;
    const up = await fetch(start.upload_url, { method: 'POST', headers: { Authorization: 'OAuth ' + p.token, offset: '0', file_size: String(size) }, body: fs.readFileSync(file) });
    const uj = await up.json().catch(() => ({}));
    if (!uj.success) throw new Error('upload failed: ' + JSON.stringify(uj).slice(0, 300));
    const fin = await graph('POST', `/${p.id}/video_reels`, { upload_phase: 'finish', video_id: start.video_id, video_state: 'PUBLISHED', description: caption }, p.token);
    if (!fin.success) throw new Error('finish failed: ' + JSON.stringify(fin));
    return start.video_id;
  }

  async function reels(a) {
    const p = pageFor(a.page);
    const from = path.resolve(a.from || path.join(__dirname, '..', 'whatif-automation'));
    const list = candidates(from, Number(a.minViews || 2000)), max = Number(a.max || 1);
    log(`  ${list.length} Shorts over ${a.minViews || 2000} views not posted to ${p.name} yet`);
    const done = [];
    for (const v of list.slice(0, max)) {
      const caption = fbCaption(v.meta.title || v.title, v.meta.description);
      log(`  ▸ ${v.video} · ${v.views} views · ${v.title}`);
      if (DRY) { done.push({ youtube: v.video, title: v.title, views: v.views, queued: true }); continue; }
      const file = videoFile(from, v);
      const id = await postReel(p, file, caption);
      const posted = read(POSTED, {}); posted[v.video] = { page: p.id, fb_video: id, at: new Date().toISOString(), views: v.views }; write(POSTED, posted);
      log(`    ✓ Reel ${id} posted`);
      done.push({ youtube: v.video, fb_video: id });
    }
    return done;
  }

  // plays and watch time per posted Reel, most played first
  async function stats(a) {
    const p = pageFor(a.page), posted = read(POSTED, {});
    const from = path.resolve(a.from || path.join(__dirname, '..', 'whatif-automation'));
    const vf = path.join(from, 'data', 'analytics', 'videos.json');
    const titles = fs.existsSync(vf) ? Object.fromEntries(JSON.parse(fs.readFileSync(vf, 'utf8')).videos.map(v => [v.video, v.title])) : {};
    const rows = [];
    for (const [yt, r] of Object.entries(posted).filter(([, r]) => r.page === p.id)) {
      const ins = await graph('GET', `/${r.fb_video}/video_insights`, {}, p.token).catch(e => ({ data: [], error: e.message }));
      const m = Object.fromEntries((ins.data || []).map(x => [x.name, x.values && x.values[0] && x.values[0].value]));
      const social = m.post_video_social_actions || {}, reacts = m.post_video_likes_by_reaction_type || {};
      rows.push({ youtube: yt, fb_video: r.fb_video, title: (titles[yt] || '').replace(/\s*#shorts\b/gi, ''), url: `https://www.facebook.com/reel/${r.fb_video}/`, at: r.at, posted: r.at.slice(0, 10), plays: m.fb_reels_total_plays || 0, replays: m.fb_reels_replay_count || 0,
        avgWatchS: Math.round((m.post_video_avg_time_watched || 0) / 100) / 10, reactions: Object.values(reacts).reduce((x, y) => x + y, 0),
        comments: social.COMMENT || 0, shares: social.SHARE || 0, followers: m.post_video_followers || 0, ytViews: r.views, error: ins.error });
    }
    rows.sort((x, y) => y.plays - x.plays);
    log('  plays  replay  avg-s  react  cmt  share  +fol  posted      youtube (yt views)');
    for (const r of rows) log(`  ${String(r.plays).padStart(5)}  ${String(r.replays).padStart(6)}  ${String(r.avgWatchS).padStart(5)}  ${String(r.reactions).padStart(5)}  ${String(r.comments).padStart(3)}  ${String(r.shares).padStart(5)}  ${String(r.followers).padStart(4)}  ${r.posted}  ${r.youtube} (${r.ytViews})${r.error ? '  ! ' + r.error : ''}`);
    if (!rows.length) log('  (nothing posted yet)');
    return rows;
  }

  // rewrite the captions of Reels already posted with the current caption format
  async function recaption(a) {
    const p = pageFor(a.page), posted = read(POSTED, {});
    const from = path.resolve(a.from || path.join(__dirname, '..', 'whatif-automation'));
    const vids = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(from, 'data', 'analytics', 'videos.json'), 'utf8')).videos.map(v => [v.video, v]));
    const meta = runMeta(from), done = [];
    for (const [yt, r] of Object.entries(posted).filter(([, r]) => r.page === p.id)) {
      const v = vids[yt] || {}, m = meta[v.run] || {};
      const caption = fbCaption(m.title || v.title, m.description);
      log(`  ▸ ${r.fb_video} · ${caption.split('\n')[0]}`);
      if (DRY) { log(caption.replace(/^/gm, '    ')); continue; }
      await graph('POST', `/${r.fb_video}`, { description: caption }, p.token);
      done.push(r.fb_video);
    }
    log(DRY ? '  (dry run)' : `  ✓ ${done.length} caption(s) updated`);
    return done;
  }

  return async (sub, a, { page }) => {
    if (sub === 'token') return token(page, a.app);
    if (sub === 'pages') { const s = read(PAGES, {}); for (const [i, p] of Object.entries(s)) log(`  ${i}  ${p.name}  (token from ${p.at.slice(0, 10)})`); return Object.keys(s); }
    if (sub === 'reels') return reels(a);
    if (sub === 'stats') return stats(a);
    if (sub === 'recaption') return recaption(a);
    die('usage: fb <token|pages|reels|stats|recaption> ... (gpc-cli help)');
  };
};
module.exports.fbCaption = fbCaption;
