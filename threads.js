'use strict';
// Threads (threads.net) through the official Threads API (graph.threads.net). App: Meta app "gitgitmiko Threads",
// credentials in ~/.config/gpc-cli/threads-app.json; the account token in ~/.config/gpc-cli/threads.json (both mode 600).
//
//   threads auth-url [--state s]          OAuth link to connect the account (redirects to the dashboard callback)
//   threads auth --code <code>            exchange the code: long-lived token (60 days), saved
//   threads refresh                       renew the token for 60 more days (cron; needs a token older than 24 h)
//   threads me                            profile, token expiry, publishing quota, 7-day account insights
//   threads post --text "..." [--image url[,url..]] [--video url] [--link url] [--first-reply "..."] [--reply-control everyone|accounts_you_follow|mentioned_only]
//                                         --first-reply: your own reply right after the post (e.g. the download link)
//                                         --topic "Valorant": topic tag, puts the post in that topic's feed (1-50 chars, no . or &)
//   threads schedule --at "2026-12-20 19:00" --text "..." [same media options]   queue a post (WIB unless the time says otherwise)
//   threads queue | cancel <id> | run-due   scheduled posts; run-due publishes the ones that are due (cron every 5 min)
//   threads posts [--limit 25]            recent posts with views, likes, replies, reposts, quotes, shares
//   threads replies <post-id>             replies to a post;  threads reply <post-id> --text "..."
//   threads hide <reply-id> [--unhide]    hide a reply;       threads delete <post-id>
// Changes support --dry-run. Images must be public JPEG/PNG URLs (Threads fetches them), videos public MP4/MOV.

const fs = require('fs'), path = require('path'), crypto = require('crypto');

module.exports = ({ log, die, DRY, CONF_DIR }) => {
  const G = 'https://graph.threads.net/v1.0';
  const APP = path.join(CONF_DIR, 'threads-app.json'), TOKEN = path.join(CONF_DIR, 'threads.json'), QUEUE = path.join(CONF_DIR, 'threads-queue.json');
  const SCOPES = ['threads_basic', 'threads_content_publish', 'threads_manage_insights', 'threads_read_replies', 'threads_manage_replies', 'threads_delete'];
  const read = (f, d) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d);
  const write = (f, v) => { fs.writeFileSync(f, JSON.stringify(v, null, 2), { mode: 0o600 }); fs.chmodSync(f, 0o600); };
  const app = () => { const a = read(APP, null); if (!a || !a.secret) die('no Threads app credentials in ' + APP); return a; };
  const account = () => { const t = read(TOKEN, null); if (!t || !t.token) die('Threads is not connected: open the link from "threads auth-url"', 3); return t; };

  async function call(method, url, params = {}, token) {
    const body = new URLSearchParams({ ...params, ...(token ? { access_token: token } : {}) });
    const r = method === 'GET' ? await fetch(`${url}?${body}`) : await fetch(url, { method, body });
    const j = await r.json().catch(() => ({}));
    if (j.error) {
      const e = new Error(`Threads ${url.replace(G, '')}: ${j.error.error_user_msg || j.error.message}`);
      if (j.error.code === 190) e.expired = true; // invalid or expired token
      throw e;
    }
    return j;
  }
  const api = (method, p, params) => call(method, G + p, params, account().token);

  // ---------------------------------------------------------------- auth
  function authUrl(state) {
    const a = app();
    const q = new URLSearchParams({ client_id: a.threadsAppId, redirect_uri: a.redirect, scope: SCOPES.join(','), response_type: 'code', state: state || crypto.randomBytes(8).toString('hex') });
    return `https://threads.net/oauth/authorize?${q}`;
  }

  async function auth(code) {
    if (!code) die('usage: threads auth --code <code>');
    const a = app();
    const short = await call('POST', 'https://graph.threads.net/oauth/access_token', { client_id: a.threadsAppId, client_secret: a.secret, grant_type: 'authorization_code', redirect_uri: a.redirect, code: code.replace(/#_$/, '') });
    const long = await call('GET', 'https://graph.threads.net/access_token', { grant_type: 'th_exchange_token', client_secret: a.secret, access_token: short.access_token });
    const me = await call('GET', `${G}/me`, { fields: 'id,username,name' }, long.access_token);
    write(TOKEN, { userId: me.id, username: me.username, name: me.name, token: long.access_token, expiresAt: new Date(Date.now() + long.expires_in * 1000).toISOString(), refreshedAt: new Date().toISOString(), scopes: SCOPES });
    log(`  ✓ connected @${me.username}; token valid until ${new Date(Date.now() + long.expires_in * 1000).toISOString().slice(0, 10)}`);
    return { username: me.username, userId: me.id };
  }

  async function refresh(force) {
    const t = account();
    if (!force && Date.now() - Date.parse(t.refreshedAt) < 24 * 3600e3) { log('  token is younger than 24 h: nothing to refresh'); return { refreshed: false, expiresAt: t.expiresAt }; }
    if (DRY) { log('  would refresh the token'); return null; }
    const r = await call('GET', 'https://graph.threads.net/refresh_access_token', { grant_type: 'th_refresh_token', access_token: t.token });
    const expiresAt = new Date(Date.now() + r.expires_in * 1000).toISOString();
    write(TOKEN, { ...t, token: r.access_token, expiresAt, refreshedAt: new Date().toISOString() });
    log(`  ✓ token renewed until ${expiresAt.slice(0, 10)}`);
    return { refreshed: true, expiresAt };
  }

  async function me() {
    const t = account();
    const until = Math.floor(Date.now() / 1000), since = until - 7 * 86400;
    const [profile, quota, ins] = await Promise.all([
      api('GET', '/me', { fields: 'id,username,name,threads_profile_picture_url,threads_biography' }),
      api('GET', `/${t.userId}/threads_publishing_limit`, { fields: 'quota_usage,config' }).catch(e => ({ error: e.message })),
      api('GET', `/${t.userId}/threads_insights`, { metric: 'views,likes,replies,reposts,quotes,followers_count', since, until }).catch(e => ({ error: e.message })),
    ]);
    const insights = {};
    for (const m of ins.data || []) insights[m.name] = m.total_value ? m.total_value.value : (m.values || []).reduce((n, v) => n + (v.value || 0), 0);
    const q = (quota.data || [])[0] || {};
    const r = { username: profile.username, name: profile.name, picture: profile.threads_profile_picture_url, bio: profile.threads_biography, expiresAt: t.expiresAt,
      quota: q.config ? { used: q.quota_usage, total: q.config.quota_total } : null, insights7d: insights };
    log(`  @${r.username} (${r.name}) · token until ${r.expiresAt.slice(0, 10)}${r.quota ? ` · posts today ${r.quota.used}/${r.quota.total}` : ''}`);
    log('  7 days: ' + Object.entries(insights).map(([k, v]) => `${k} ${v}`).join(' · '));
    return r;
  }

  // ---------------------------------------------------------------- publish
  const urlList = v => String(v || '').split(',').map(s => s.trim()).filter(Boolean);
  function checkPost(a) {
    const text = String(a.text || '').trim();
    const images = urlList(a.image), video = a.video ? String(a.video) : null;
    if (!text && !images.length && !video) die('a post needs --text, --image or --video');
    if ([...text].length > 500) die(`text is ${[...text].length} characters; Threads allows 500`);
    for (const u of [...images, video, a.link].filter(Boolean)) if (!/^https:\/\/\S+$/.test(u)) die(`not a public https URL: ${u}`);
    if (images.length + (video ? 1 : 0) > 20) die('a carousel takes at most 20 items');
    if (a.link && (images.length || video)) die('--link only works on a text post (Threads shows it as a link preview)');
    const reply_control = a.replyControl || 'everyone';
    if (!['everyone', 'accounts_you_follow', 'mentioned_only'].includes(reply_control)) die('--reply-control everyone | accounts_you_follow | mentioned_only');
    const topic_tag = String(a.topic || '').trim().replace(/^#/, '') || null;
    if (topic_tag && (topic_tag.length > 50 || /[.&]/.test(topic_tag))) die('--topic is 1-50 characters without "." or "&"');
    const first_reply = String(a.firstReply || '').trim() || null;
    if (first_reply && [...first_reply].length > 500) die('--first-reply is longer than 500 characters');
    return { text, images, video, link: a.link || null, reply_control, first_reply, topic_tag };
  }

  // media containers are processed by Threads before they can be published
  async function ready(id) {
    for (let i = 0; i < 60; i++) {
      const s = await api('GET', `/${id}`, { fields: 'status,error_message' });
      if (s.status === 'FINISHED' || s.status === 'PUBLISHED') return;
      if (s.status === 'ERROR' || s.status === 'EXPIRED') throw new Error(`Threads could not process the media: ${s.error_message || s.status}`);
      await new Promise(r => setTimeout(r, 3000));
    }
    throw new Error('media still processing after 3 minutes');
  }

  async function publish(p, replyTo) {
    const t = account();
    const base = { reply_control: p.reply_control, ...(replyTo ? { reply_to_id: replyTo } : {}), ...(p.topic_tag && !replyTo ? { topic_tag: p.topic_tag } : {}) };
    const items = [...p.images.map(u => ({ media_type: 'IMAGE', image_url: u })), ...(p.video ? [{ media_type: 'VIDEO', video_url: p.video }] : [])];
    let container;
    if (items.length > 1) {
      const children = [];
      for (const it of items) { const c = await api('POST', `/${t.userId}/threads`, { ...it, is_carousel_item: 'true' }); await ready(c.id); children.push(c.id); }
      container = await api('POST', `/${t.userId}/threads`, { ...base, media_type: 'CAROUSEL', children: children.join(','), text: p.text });
    } else if (items.length === 1) {
      container = await api('POST', `/${t.userId}/threads`, { ...base, ...items[0], text: p.text });
    } else {
      container = await api('POST', `/${t.userId}/threads`, { ...base, media_type: 'TEXT', text: p.text, ...(p.link ? { link_attachment: p.link } : {}) });
    }
    // Threads needs a moment before a fresh container can be published, text and replies included: wait for its
    // status, then retry the publish while it still answers "not found"
    await ready(container.id);
    let pub;
    for (let i = 0; ; i++) {
      try { pub = await api('POST', `/${t.userId}/threads_publish`, { creation_id: container.id }); break; }
      catch (e) { if (i >= 5 || !/not be found|tidak dapat ditemukan|does not exist|not found/i.test(e.message)) throw e; await new Promise(r => setTimeout(r, 4000 * (i + 1))); }
    }
    const post = await api('GET', `/${pub.id}`, { fields: 'id,permalink,timestamp' }).catch(() => ({ id: pub.id }));
    const out = { id: pub.id, permalink: post.permalink || null, timestamp: post.timestamp || new Date().toISOString() };
    if (p.first_reply && !replyTo) {
      await new Promise(r => setTimeout(r, 5000)); // the new post must be visible before it can be replied to
      try { out.firstReply = (await publish({ text: p.first_reply, images: [], video: null, link: null, reply_control: 'everyone' }, pub.id)).id; }
      catch (e) { out.firstReplyError = e.message; } // the post itself is out: report, do not fail
    }
    return out;
  }

  async function post(a) {
    const p = checkPost(a);
    const kind = p.images.length + (p.video ? 1 : 0) > 1 ? 'carousel' : p.video ? 'video' : p.images.length ? 'image' : 'text';
    log(`  ${kind} post, ${[...p.text].length}/500 characters${p.link ? ' + link ' + p.link : ''}${p.first_reply ? ' + first reply' : ''}${p.topic_tag ? ' · topic ' + p.topic_tag : ''}${p.reply_control !== 'everyone' ? ' · replies: ' + p.reply_control : ''}`);
    if (DRY) { log('  (dry run: not posted)'); return null; }
    const r = await publish(p);
    log(`  ✓ posted ${r.permalink || r.id}${r.firstReply ? ' + first reply' : ''}`);
    if (r.firstReplyError) log(`  ! first reply failed: ${r.firstReplyError}`);
    return r;
  }

  // ---------------------------------------------------------------- schedule
  // "2026-12-20 19:00" is WIB (the server and the owner are in Jakarta); a full ISO time with a zone is taken as is
  function parseAt(s) {
    const v = String(s || '').trim();
    const iso = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(v) ? v.replace(' ', 'T') + '+07:00' : v;
    const d = new Date(iso);
    if (!v || isNaN(d)) die('--at "YYYY-MM-DD HH:MM" (WIB) or an ISO time');
    return d;
  }

  function schedule(a) {
    const p = checkPost(a), at = parseAt(a.at);
    if (at < Date.now() - 60e3) die('that time is in the past');
    const q = read(QUEUE, []);
    const item = { id: crypto.randomBytes(4).toString('hex'), at: at.toISOString(), ...p, status: 'scheduled', createdAt: new Date().toISOString() };
    log(`  ${DRY ? 'would schedule' : 'scheduled'} for ${at.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB${DRY ? '' : ` (${item.id})`}`);
    if (DRY) return null;
    q.push(item); write(QUEUE, q);
    return item;
  }

  function cancel(id) {
    const q = read(QUEUE, []), i = q.findIndex(x => x.id === id && x.status === 'scheduled');
    if (i < 0) die(`no scheduled post ${id}`);
    if (DRY) { log(`  would cancel ${id}`); return null; }
    q[i].status = 'cancelled'; write(QUEUE, q);
    log(`  ✓ cancelled ${id}`);
    return q[i];
  }

  async function runDue() {
    const q = read(QUEUE, []), due = q.filter(x => x.status === 'scheduled' && Date.parse(x.at) <= Date.now());
    if (!due.length) return [];
    const done = [];
    for (const item of due) {
      // mark first, so a crash mid-publish never posts the same thing twice
      item.status = 'posting'; write(QUEUE, q);
      try {
        const r = await publish(item);
        Object.assign(item, { status: 'posted', postId: r.id, permalink: r.permalink, postedAt: new Date().toISOString() });
        log(`  ✓ ${item.id} posted ${r.permalink || r.id}`);
      } catch (e) {
        Object.assign(item, { status: 'failed', error: e.message });
        log(`  ✗ ${item.id}: ${e.message}`);
      }
      write(QUEUE, q); done.push(item);
    }
    return done;
  }

  // ---------------------------------------------------------------- read
  async function posts(limit) {
    const t = account();
    const list = (await api('GET', `/${t.userId}/threads`, { fields: 'id,text,media_type,media_url,thumbnail_url,permalink,timestamp,is_quote_post', limit: String(Math.min(100, Number(limit) || 25)) })).data || [];
    return Promise.all(list.map(async p => {
      const ins = await api('GET', `/${p.id}/insights`, { metric: 'views,likes,replies,reposts,quotes,shares' }).catch(() => ({ data: [] }));
      const m = Object.fromEntries((ins.data || []).map(x => [x.name, (x.values || [])[0] ? x.values[0].value : (x.total_value || {}).value || 0]));
      return { ...p, insights: m };
    }));
  }

  async function replies(id) {
    if (!/^\d+$/.test(id || '')) die('usage: threads replies <post-id>');
    return (await api('GET', `/${id}/replies`, { fields: 'id,text,username,timestamp,permalink,hide_status,has_replies' })).data || [];
  }

  async function reply(id, a) {
    if (!/^\d+$/.test(id || '')) die('usage: threads reply <post-id> --text "..."');
    const p = checkPost({ text: a.text });
    log(`  reply to ${id}: ${[...p.text].length}/500 characters`);
    if (DRY) { log('  (dry run: not posted)'); return null; }
    const r = await publish(p, id);
    log(`  ✓ replied ${r.permalink || r.id}`);
    return r;
  }

  async function hide(id, unhide) {
    if (!/^\d+$/.test(id || '')) die('usage: threads hide <reply-id> [--unhide]');
    if (DRY) { log(`  would ${unhide ? 'unhide' : 'hide'} ${id}`); return null; }
    await api('POST', `/${id}/manage_reply`, { hide: unhide ? 'false' : 'true' });
    log(`  ✓ ${unhide ? 'shown' : 'hidden'} ${id}`);
    return { id, hidden: !unhide };
  }

  async function del(id) {
    if (!/^\d+$/.test(id || '')) die('usage: threads delete <post-id>');
    if (DRY) { log(`  would delete ${id}`); return null; }
    await api('DELETE', `/${id}`);
    log(`  ✓ deleted ${id}`);
    return { id, deleted: true };
  }

  return async (sub, a) => {
    if (sub === 'auth-url') { const u = authUrl(a.state); log(u); return { url: u }; }
    if (sub === 'auth') return auth(a.code);
    if (sub === 'refresh') return refresh(a.force);
    if (sub === 'me') return me();
    if (sub === 'post') return post(a);
    if (sub === 'schedule') return schedule(a);
    if (sub === 'queue') {
      const q = read(QUEUE, []).slice(-100);
      for (const x of q) log(`  ${x.id} ${x.status.padEnd(9)} ${new Date(x.at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}  ${x.text.slice(0, 60).replace(/\n/g, ' ')}${x.error ? '  ! ' + x.error : ''}`);
      return q;
    }
    if (sub === 'cancel') return cancel(a.key);
    if (sub === 'run-due') return runDue();
    if (sub === 'posts') {
      const r = await posts(a.limit);
      for (const p of r) log(`  ${p.timestamp.slice(0, 16)} ${String(p.insights.views ?? '-').padStart(6)} views ${String(p.insights.likes ?? '-').padStart(4)} ♥ ${String(p.insights.replies ?? '-').padStart(3)} 💬  ${(p.text || p.media_type).slice(0, 50).replace(/\n/g, ' ')}`);
      return r;
    }
    if (sub === 'replies') { const r = await replies(a.key); for (const x of r) log(`  ${x.id} @${x.username}: ${(x.text || '').slice(0, 80)}${x.hide_status === 'HIDDEN' ? ' (hidden)' : ''}`); return r; }
    if (sub === 'reply') return reply(a.key, a);
    if (sub === 'hide') return hide(a.key, a.unhide);
    if (sub === 'delete') return del(a.key);
    die('usage: threads <auth-url|auth|refresh|me|post|schedule|queue|cancel|run-due|posts|replies|reply|hide|delete> ... (gpc-cli help)');
  };
};
