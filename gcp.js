'use strict';
// Google Cloud / Firebase projects through the official REST APIs, signed with the gcloud login (see gcloud.js).
//
//   gcp projects                              projects: billing on/off, Firebase on/off
//   gcp info --project p                      summary: billing, Firebase resources, apps, enabled APIs, Auth users,
//                                             Firestore and Realtime Database
//   gcp create --project id --name "Name" [--firebase]   new project (id: 6-30 chars, lowercase, digits, -), optionally
//                                             with Firebase added
//   gcp services --project p                  enabled APIs;  gcp enable|disable <api> --project p
//   gcp apps --project p                      Firebase Android / iOS / web apps (package, SHA-1)
//   gcp add-android --project p --package com.x.y --name "App"   register an Android app in Firebase
//   gcp add-sha <app-id> --project p --key-hash <SHA-1|SHA-256>   add a signing certificate to an Android app
//   gcp android-config <app-id> --project p [--out google-services.json]
//   gcp auth --project p                      sign-in methods, authorized domains, user count
//   gcp users --project p [--limit 20]        Auth users (emails partly hidden), provider, created, last sign-in
//   gcp firestore --project p [--path col[/doc...]] [--limit 20]   collections, documents, or one document
//   gcp logs --project p [--hours 24] [--severity WARNING] [--limit 20]   Cloud Logging entries
//   gcp fcm --project p --topic t|--device <token> --title t --text body [--data '{"k":"v"}']   push notification
//                                             (--data: data-only for apps that show it themselves); --dry-run validates only
// Changes support --dry-run. The Auth password-hash key and API key values are never printed.

const fs = require('fs');

// Firestore REST values -> plain JSON
const val = v => {
  if (!v) return null;
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, val(x)]));
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(val);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('nullValue' in v) return null;
  if ('geoPointValue' in v) return v.geoPointValue;
  return Object.values(v)[0];
};
const mask = e => e ? e.replace(/^(.{2})[^@]*/, '$1***') : '';

module.exports = ({ log, die, DRY }) => {
  const { api } = require('./gcloud')(die);
  const RM = 'https://cloudresourcemanager.googleapis.com', FB = 'https://firebase.googleapis.com/v1beta1',
    SU = 'https://serviceusage.googleapis.com/v1', IDT = 'https://identitytoolkit.googleapis.com';

  const projectArg = a => { if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(a.project || '')) die('--project <project-id> is required (see: gcp projects)'); return a.project; };
  const soft = p => p.catch(e => ({ _error: /^RESOURCE_EXHAUSTED/.test(e.message) ? 'Google rate limit, try again in a minute' : e.message }));
  // long-running operation: poll <base>/<op.name> until done
  async function wait(base, op, what, project) {
    for (let i = 0; i < 120 && !op.done; i++) { await new Promise(r => setTimeout(r, 2000)); op = await api('GET', `${base}/${op.name}`, null, project); }
    if (op.error) throw new Error(`${what}: ${op.error.message}`);
    if (!op.done) throw new Error(`${what}: did not finish in 4 minutes (still running at Google)`);
    return op.response;
  }
  const day = ms => ms ? new Date(Number(ms)).toISOString().slice(0, 10) : '-';

  async function projects() {
    const list = await api('GET', `${RM}/v1/projects?filter=lifecycleState:ACTIVE`);
    const out = [];
    for (const p of list.projects || []) {   // one at a time: Cloud Billing has a low per-minute quota for gcloud logins
      const [b, fb] = await Promise.all([
        soft(api('GET', `https://cloudbilling.googleapis.com/v1/projects/${p.projectId}/billingInfo`)),
        soft(api('GET', `${FB}/projects/${p.projectId}`, null, p.projectId)),
      ]);
      out.push({ id: p.projectId, name: p.name, number: p.projectNumber, created: (p.createTime || '').slice(0, 10), billing: b._error ? null : !!b.billingEnabled, firebase: !fb._error });
    }
    out.sort((a, b) => a.id.localeCompare(b.id));
    for (const p of out) log(`  ${p.id.padEnd(32)} billing ${p.billing === null ? '?  ' : p.billing ? 'on ' : 'off'}  ${p.firebase ? 'Firebase' : '        '}  ${p.created}  ${p.name}`);
    return out;
  }

  async function apps(project, quiet) {
    const [and, ios, web] = await Promise.all(['androidApps', 'iosApps', 'webApps'].map(k => soft(api('GET', `${FB}/projects/${project}/${k}`, null, project))));
    const out = [
      ...(and.apps || []).map(x => ({ platform: 'android', appId: x.appId, name: x.displayName, id: x.packageName, sha: (x.sha1Hashes || []).concat(x.sha256Hashes || []) })),
      ...(ios.apps || []).map(x => ({ platform: 'ios', appId: x.appId, name: x.displayName, id: x.bundleId })),
      ...(web.apps || []).map(x => ({ platform: 'web', appId: x.appId, name: x.displayName, id: '' })),
    ];
    if (!quiet) {
      for (const x of out) {
        log(`  ${x.platform.padEnd(8)} ${(x.name || '').padEnd(24)} ${x.id || ''}`);
        log(`           ${x.appId}${x.sha && x.sha.length ? '\n           SHA: ' + x.sha.join(', ') : ''}`);
      }
      if (!out.length) log('  (no Firebase apps)');
    }
    return out;
  }

  async function authInfo(project, quiet) {
    const [cfg, idps, count] = await Promise.all([
      api('GET', `${IDT}/admin/v2/projects/${project}/config`, null, project),
      soft(api('GET', `${IDT}/admin/v2/projects/${project}/defaultSupportedIdpConfigs`, null, project)),
      soft(api('POST', `${IDT}/v1/projects/${project}/accounts:query`, { returnUserInfo: false }, project)),
    ]);
    const s = cfg.signIn || {}; // deliberately not cfg.signIn.hashConfig (password-hash signer key)
    const methods = [];
    if (s.email && s.email.enabled) methods.push(s.email.passwordRequired === false ? 'email link' : 'email/password');
    if (s.phoneNumber && s.phoneNumber.enabled) methods.push('phone');
    if (s.anonymous && s.anonymous.enabled) methods.push('anonymous');
    for (const c of idps.defaultSupportedIdpConfigs || []) if (c.enabled) methods.push(c.name.split('/').pop());
    const r = { methods, authorizedDomains: cfg.authorizedDomains || [], users: count._error ? null : Number(count.recordsCount || 0) };
    if (!quiet) {
      log(`  sign-in methods     ${methods.join(', ') || '(none)'}`);
      log(`  authorized domains  ${r.authorizedDomains.join(', ')}`);
      log(`  users               ${r.users === null ? '? (' + count._error + ')' : r.users}`);
    }
    return r;
  }

  async function users(project, a) {
    const n = Math.min(500, Math.max(1, Number(a.limit || 20)));
    const r = await api('GET', `${IDT}/v1/projects/${project}/accounts:batchGet?maxResults=${n}`, null, project);
    const out = (r.users || []).map(u => ({
      uid: u.localId, email: mask(u.email), providers: (u.providerUserInfo || []).map(p => p.providerId), disabled: !!u.disabled,
      created: day(u.createdAt), lastSignIn: day(u.lastLoginAt),
    }));
    for (const u of out) log(`  ${u.uid.padEnd(30)} ${u.email.padEnd(28)} ${u.providers.join(',').padEnd(16)} created ${u.created}  last ${u.lastSignIn}${u.disabled ? '  (disabled)' : ''}`);
    if (!out.length) log('  (no users)');
    return out;
  }

  const fields = d => Object.fromEntries(Object.entries(d.fields || {}).map(([k, x]) => [k, val(x)]));

  async function firestore(project, a) {
    const root = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents`;
    const p = (a.path || '').replace(/^\/+|\/+$/g, '');
    if (p && (!/^[\w.@-]+(\/[\w.@-]+)*$/.test(p) || /(^|\/)\.+(\/|$)/.test(p))) die('--path: collection or collection/document, e.g. users or users/abc');
    const n = Math.min(300, Math.max(1, Number(a.limit || 20)));
    if (!p) {
      const r = await api('POST', `${root}:listCollectionIds`, { pageSize: 100 });
      for (const c of r.collectionIds || []) log('  ' + c);
      if (!(r.collectionIds || []).length) log('  (no collections)');
      return { collections: r.collectionIds || [] };
    }
    const segs = p.split('/');
    if (segs.length % 2 === 0) {   // a document: its fields and subcollections
      const [d, sub] = await Promise.all([api('GET', `${root}/${p}`), soft(api('POST', `${root}/${p}:listCollectionIds`, { pageSize: 100 }))]);
      const f = fields(d);
      log(JSON.stringify(f, null, 2).split('\n').map(l => '  ' + l).join('\n'));
      if ((sub.collectionIds || []).length) log('  subcollections: ' + sub.collectionIds.join(', '));
      return { path: p, updated: d.updateTime, fields: f, subcollections: sub.collectionIds || [] };
    }
    const r = await api('GET', `${root}/${p}?pageSize=${n}`);
    const docs = (r.documents || []).map(d => ({ id: d.name.split('/').pop(), updated: d.updateTime, fields: fields(d) }));
    for (const d of docs) log(`  ${d.id.padEnd(30)} ${d.updated.slice(0, 16)}  ${JSON.stringify(d.fields).slice(0, 100)}`);
    log(`  ${docs.length} document(s)${r.nextPageToken ? ' (more: raise --limit)' : ''}`);
    return { path: p, documents: docs, more: !!r.nextPageToken };
  }

  async function info(project) {
    const [p, bill, fb, svc, fs_, rtdb] = await Promise.all([
      api('GET', `${RM}/v1/projects/${project}`),
      soft(api('GET', `https://cloudbilling.googleapis.com/v1/projects/${project}/billingInfo`)),
      soft(api('GET', `${FB}/projects/${project}`, null, project)),
      soft(api('GET', `${SU}/projects/${project}/services?filter=state:ENABLED&pageSize=200`)),
      soft(api('GET', `https://firestore.googleapis.com/v1/projects/${project}/databases`)),
      soft(api('GET', `https://firebasedatabase.googleapis.com/v1beta/projects/${project}/locations/-/instances`, null, project)),
    ]);
    const firebase = !fb._error;
    const r = {
      id: p.projectId, name: p.name, number: p.projectNumber, created: (p.createTime || '').slice(0, 10),
      billing: bill._error ? null : !!bill.billingEnabled, firebase,
      enabledApis: (svc.services || []).length,
      firestore: (fs_.databases || []).map(d => ({ id: d.name.split('/').pop(), location: d.locationId, type: d.type })),
      realtimeDatabase: (rtdb.instances || []).map(i => ({ url: i.databaseUrl, state: i.state })),
      apps: firebase ? await apps(project, true) : [],
      auth: await soft(authInfo(project, true)),
    };
    log(`  ${r.name} (${r.id}, #${r.number}), created ${r.created}`);
    log(`  billing             ${r.billing === null ? '? (' + bill._error + ')' : r.billing ? 'on' : 'off (free tier / Firebase Spark)'}`);
    log(`  Firebase            ${firebase ? 'yes, hosting ' + ((fb.resources || {}).hostingSite || '-') : 'no'}`);
    log(`  enabled APIs        ${r.enabledApis}  (gcp services)`);
    log(`  apps                ${r.apps.map(x => `${x.platform} ${x.id || x.name}`).join(', ') || '-'}`);
    log(`  Auth                ${r.auth._error ? '? (' + r.auth._error + ')' : `${r.auth.users} user(s); ${r.auth.methods.join(', ') || 'no sign-in methods'}`}`);
    log(`  Firestore           ${r.firestore.map(d => `${d.id} ${d.location}`).join(', ') || '-'}`);
    log(`  Realtime Database   ${r.realtimeDatabase.map(i => `${i.url} ${i.state}`).join(', ') || '-'}`);
    return r;
  }

  async function services(project) {
    const out = [];
    let tok = '';
    do {
      const r = await api('GET', `${SU}/projects/${project}/services?filter=state:ENABLED&pageSize=200${tok ? '&pageToken=' + tok : ''}`);
      out.push(...(r.services || []).map(s => ({ name: s.config.name, title: s.config.title })));
      tok = r.nextPageToken;
    } while (tok);
    for (const s of out) log(`  ${s.name.padEnd(44)} ${s.title}`);
    return out;
  }

  async function toggle(project, svc, on) {
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(svc || '')) die(`usage: gcp ${on ? 'enable' : 'disable'} <api, e.g. firestore.googleapis.com> --project p`);
    if (DRY) { log(`  would ${on ? 'enable' : 'disable'} ${svc} on ${project}`); return { dryRun: true }; }
    const op = await api('POST', `${SU}/projects/${project}/services/${svc}:${on ? 'enable' : 'disable'}`, on ? {} : { disableDependentServices: false });
    await wait(SU, op, svc);
    log(`  ✓ ${svc} ${on ? 'enabled' : 'disabled'} on ${project}`);
    return { service: svc, enabled: on };
  }

  async function create(a) {
    const id = projectArg(a), name = a.name || id;
    if (name.length < 4 || name.length > 30) die('--name must be 4-30 characters');
    const taken = await soft(api('GET', `${RM}/v1/projects/${id}`));
    if (!taken._error) die(`project ${id} already exists (yours)`);
    if (DRY) { log(`  would create project ${id} "${name}"${a.firebase ? ' and add Firebase' : ''}`); return { dryRun: true }; }
    await wait(`${RM}/v3`, await api('POST', `${RM}/v3/projects`, { projectId: id, displayName: name }), 'create project');
    log(`  ✓ project ${id} created`);
    if (a.firebase) {
      await wait(SU, await api('POST', `${SU}/projects/${id}/services/firebase.googleapis.com:enable`, {}), 'enable Firebase API');
      await wait(FB, await api('POST', `${FB}/projects/${id}:addFirebase`, {}, id), 'add Firebase', id);
      log(`  ✓ Firebase added: https://console.firebase.google.com/project/${id}/overview`);
    }
    return { id, name, firebase: !!a.firebase };
  }

  async function addAndroid(project, a) {
    if (!/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/.test(a.package || '')) die('--package com.example.app is required');
    if (DRY) { log(`  would register Android app ${a.package} in ${project}`); return { dryRun: true }; }
    const r = await wait(FB, await api('POST', `${FB}/projects/${project}/androidApps`, { packageName: a.package, displayName: a.name || a.package }, project), 'add Android app', project);
    log(`  ✓ ${r.packageName} → app id ${r.appId}  (next: gcp add-sha / gcp android-config)`);
    return { appId: r.appId, package: r.packageName };
  }

  const appArg = a => { if (!/^1:\d+:android:[0-9a-f]+$/.test(a.key || '')) die('expected an Android app id like 1:123:android:abc (see: gcp apps)'); return a.key; };

  async function addSha(project, a) {
    const app = appArg(a), h = (a.keyHash || '').replace(/:/g, '').toLowerCase();
    const certType = h.length === 40 ? 'SHA_1' : h.length === 64 ? 'SHA_256' : die('--key-hash: a SHA-1 or SHA-256 fingerprint (keytool -list -v)');
    if (!/^[0-9a-f]+$/.test(h)) die('--key-hash: hex digits (colons allowed)');
    if (DRY) { log(`  would add ${certType} ${h} to ${app}`); return { dryRun: true }; }
    await api('POST', `${FB}/projects/${project}/androidApps/${app}/sha`, { shaHash: h, certType }, project);
    log(`  ✓ ${certType} added to ${app}`);
    return { app, certType, sha: h };
  }

  async function androidConfig(project, a) {
    const app = appArg(a);
    const r = await api('GET', `${FB}/projects/${project}/androidApps/${app}/config`, null, project);
    const txt = Buffer.from(r.configFileContents, 'base64').toString('utf8');
    // the file holds the app's API key (meant to ship inside the app), so write it to a file rather than the terminal
    const out = a.out || r.configFilename || 'google-services.json';
    fs.writeFileSync(out, txt);
    log(`  ✓ wrote ${out}`);
    return { file: out };
  }

  async function logs(project, a) {
    const hours = Math.min(720, Math.max(1, Number(a.hours || 24)));
    const sev = (a.severity || 'WARNING').toUpperCase();
    if (!/^(DEFAULT|DEBUG|INFO|NOTICE|WARNING|ERROR|CRITICAL|ALERT|EMERGENCY)$/.test(sev)) die('--severity: DEFAULT, INFO, WARNING, ERROR, CRITICAL...');
    const n = Math.min(200, Math.max(1, Number(a.limit || 20)));
    const filter = `timestamp>="${new Date(Date.now() - hours * 3600e3).toISOString()}" AND severity>=${sev}`;
    const r = await api('POST', 'https://logging.googleapis.com/v2/entries:list', { resourceNames: [`projects/${project}`], filter, orderBy: 'timestamp desc', pageSize: n });
    const out = (r.entries || []).map(e => {
      const pp = e.protoPayload || {}, jp = e.jsonPayload || {};
      const msg = e.textPayload || jp.message || (pp.methodName ? `${pp.serviceName} ${pp.methodName}${pp.status && pp.status.message ? ': ' + pp.status.message : ''}` : JSON.stringify(jp).slice(0, 200));
      return { time: e.timestamp, severity: e.severity || 'DEFAULT', resource: e.resource && e.resource.type, log: (e.logName || '').split('/').pop().replace(/%2F/g, '/'), message: msg };
    });
    for (const e of out) log(`  ${e.time.slice(0, 19)} ${e.severity.padEnd(8)} ${(e.resource || '').padEnd(20)} ${String(e.message).replace(/\s+/g, ' ').slice(0, 140)}`);
    log(`  ${out.length} entr${out.length === 1 ? 'y' : 'ies'} at ${sev} or above in the last ${hours} h`);
    return out;
  }

  async function fcm(project, a) {
    if (!a.topic === !a.device) die('give exactly one of --topic <name> or --device <registration token>');
    if (a.topic && !/^[a-zA-Z0-9-_.~%]{1,900}$/.test(a.topic)) die('--topic: letters, digits and -_.~% only');
    if (!a.title || !a.text) die('--title and --text are required');
    // --data '{"k":"v"}': data-only message (title/text go in as data title/body) for apps that build the notification themselves
    let data = null;
    if (a.data) {
      try { data = JSON.parse(a.data); } catch { die('--data must be a JSON object, e.g. {"type":"new_content"}'); }
      if (!data || typeof data !== 'object' || Array.isArray(data) || Object.values(data).some(v => typeof v !== 'string')) die('--data: a JSON object of string values');
    }
    const to = a.topic ? { topic: a.topic } : { token: a.device };
    const message = data ? { ...to, data: { ...data, title: a.title, body: a.text }, android: { priority: 'high' } } : { ...to, notification: { title: a.title, body: a.text } };
    const r = await api('POST', `https://fcm.googleapis.com/v1/projects/${project}/messages:send`, { validate_only: !!DRY, message }, project);
    log(DRY ? `  ✓ valid; not sent (dry run) to ${a.topic ? 'topic ' + a.topic : 'one device'}` : `  ✓ sent to ${a.topic ? 'topic ' + a.topic : 'one device'}: ${r.name}`);
    return { sent: !DRY, name: r.name };
  }

  return async (sub, a) => {
    if (sub === 'projects') return projects();
    if (sub === 'create') return create(a);
    const p = sub && projectArg(a);
    if (sub === 'info') return info(p);
    if (sub === 'services') return services(p);
    if (sub === 'enable' || sub === 'disable') return toggle(p, a.key, sub === 'enable');
    if (sub === 'apps') return apps(p);
    if (sub === 'add-android') return addAndroid(p, a);
    if (sub === 'add-sha') return addSha(p, a);
    if (sub === 'android-config') return androidConfig(p, a);
    if (sub === 'auth') return authInfo(p);
    if (sub === 'users') return users(p, a);
    if (sub === 'firestore') return firestore(p, a);
    if (sub === 'logs') return logs(p, a);
    if (sub === 'fcm') return fcm(p, a);
    die('usage: gcp <projects|info|create|services|enable|disable|apps|add-android|add-sha|android-config|auth|users|firestore|logs|fcm> ... (gpc-cli help)');
  };
};
module.exports.val = val; module.exports.mask = mask;
