'use strict';
// Google AI Studio / Gemini API keys through the official Google Cloud APIs (no browser): an AI Studio key is a
// Google Cloud API key restricted to generativelanguage.googleapis.com. Auth: the gcloud CLI login
// (gcloud auth login); gcloud is ~/google-cloud-sdk/bin/gcloud or $GCLOUD.
//
//   aistudio projects                         projects: Gemini API on/off, billing on/off (AI Studio: off = Free tier), key count
//   aistudio keys [--project p]               keys of every project (or one): restrictions, 7-day requests and errors
//   aistudio create --project p --name n      new key restricted to the Gemini API; prints the key once
//   aistudio delete <uid> --project p         delete a key (Google keeps it 30 days: aistudio restore)
//   aistudio restore <uid> --project p        undo a delete
//   aistudio restrict <uid> --project p --services s1,s2   allow only these APIs (e.g. generativelanguage.googleapis.com)
//   aistudio key-string <uid> --project p     print the key itself
//   aistudio usage [--project p] [--days 30]  Gemini tokens per model (input + output) for projects with billing on
// Changes support --dry-run. Key values are never printed except by create and key-string.

const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');

const GEMINI = 'generativelanguage.googleapis.com';

module.exports = ({ log, die, DRY }) => {
  const GCLOUD = process.env.GCLOUD || [path.join(os.homedir(), 'google-cloud-sdk', 'bin', 'gcloud'), '/usr/bin/gcloud'].find(f => fs.existsSync(f));
  let token = null;
  function auth() {
    if (token) return token;
    if (!GCLOUD) die('gcloud not installed (expected ~/google-cloud-sdk/bin/gcloud)');
    try {
      token = execFileSync(GCLOUD, ['auth', 'print-access-token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch (e) {
      die('gcloud is not signed in: run "gcloud auth login --no-launch-browser"', 3);
    }
    return token;
  }

  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + auth(), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (j.error) { const e = new Error(`${j.error.status || r.status}: ${j.error.message}`); e.status = j.error.status; throw e; }
    return j;
  }
  // long-running operations (create, delete, undelete, patch)
  async function wait(op) {
    for (let i = 0; i < 60 && !op.done; i++) { await new Promise(r => setTimeout(r, 1000)); op = await api('GET', `https://apikeys.googleapis.com/v2/${op.name}`); }
    if (op.error) throw new Error(op.error.message);
    if (!op.done) throw new Error('operation did not finish in 60 s');
    return op.response;
  }

  const keysUrl = p => `https://apikeys.googleapis.com/v2/projects/${p}/locations/global/keys`;
  const projectArg = a => { if (!/^[a-z][a-z0-9-]{4,29}$/.test(a.project || '')) die('--project <project-id> is required (see: aistudio projects)'); return a.project; };
  const uidArg = a => { if (!/^[0-9a-f-]{36}$/.test(a.key || '')) die('expected a key uid (see: aistudio keys)'); return a.key; };

  async function projects() {
    const list = (await api('GET', 'https://cloudresourcemanager.googleapis.com/v1/projects?filter=lifecycleState:ACTIVE')).projects || [];
    return Promise.all(list.map(async p => {
      const id = p.projectId;
      const [svc, bill, keys] = await Promise.all([
        api('GET', `https://serviceusage.googleapis.com/v1/projects/${id}/services/${GEMINI}`).catch(e => ({ error: e.message })),
        api('GET', `https://cloudbilling.googleapis.com/v1/projects/${id}/billingInfo`).catch(e => ({ error: e.message })),
        api('GET', keysUrl(id)).catch(e => ({ error: e.message })),
      ]);
      return { id, name: p.name, number: p.projectNumber, gemini: svc.state === 'ENABLED', billing: bill.error ? null : !!bill.billingEnabled, keys: keys.error ? null : (keys.keys || []).length };
    })).then(r => r.sort((a, b) => a.id.localeCompare(b.id)));
  }

  // requests per key over the last 7 days, from Cloud Monitoring (credential_id = "apikey:<uid>")
  async function usage(project) {
    const end = new Date(), start = new Date(end - 7 * 86400e3);
    const q = new URLSearchParams({
      filter: 'metric.type="serviceruntime.googleapis.com/api/request_count" AND resource.type="consumed_api"',
      'interval.startTime': start.toISOString(), 'interval.endTime': end.toISOString(),
      'aggregation.alignmentPeriod': '604800s', 'aggregation.perSeriesAligner': 'ALIGN_SUM', 'aggregation.crossSeriesReducer': 'REDUCE_SUM',
    });
    for (const f of ['resource.labels.credential_id', 'resource.labels.service', 'metric.labels.response_code_class']) q.append('aggregation.groupByFields', f);
    const d = await api('GET', `https://monitoring.googleapis.com/v3/projects/${project}/timeSeries?${q}`);
    const out = {};
    for (const s of d.timeSeries || []) {
      const uid = (s.resource.labels.credential_id || '').replace(/^apikey:/, '');
      if (!uid) continue;
      const n = (s.points || []).reduce((t, p) => t + Number(p.value.int64Value || 0), 0);
      const u = out[uid] = out[uid] || { requests: 0, errors: 0, services: {} };
      u.requests += n;
      if (!/^2/.test(s.metric.labels.response_code_class || '2')) u.errors += n;
      const svc = s.resource.labels.service; u.services[svc] = (u.services[svc] || 0) + n;
    }
    return out;
  }

  async function keys(a) {
    const ids = a.project ? [a.project] : (await projects()).map(p => p.id);
    const rows = [];
    await Promise.all(ids.map(async id => {
      // showDeleted: keys deleted in the last 30 days can still be restored
      const [k, u] = await Promise.all([api('GET', keysUrl(id) + '?showDeleted=true'), usage(id).catch(e => ({ _error: e.message }))]);
      for (const key of k.keys || []) {
        const uid = key.uid || key.name.split('/').pop();
        const targets = ((key.restrictions || {}).apiTargets || []).map(t => t.service);
        const app = key.restrictions ? Object.keys(key.restrictions).filter(x => x !== 'apiTargets') : [];
        rows.push({
          project: id, uid, name: key.displayName || '', created: (key.createTime || '').slice(0, 10), deleted: key.deleteTime ? key.deleteTime.slice(0, 10) : null,
          gemini: targets.includes(GEMINI), targets, appRestriction: app[0] || null,
          unrestricted: !targets.length, usage7d: u._error ? null : (u[uid] || { requests: 0, errors: 0, services: {} }), usageError: u._error || null,
        });
      }
    }));
    return rows.sort((x, y) => x.project.localeCompare(y.project) || x.name.localeCompare(y.name));
  }

  // Gemini tokens per model over N days, from Cloud Monitoring: output tokens have their own metric, input tokens are
  // only counted by the per-tier quota metrics (.../quota/<..>_input_token_count/usage), so those are summed.
  async function tokens(project, days) {
    const end = new Date(), start = new Date(end - days * 86400e3);
    const series = async (type) => {
      const q = new URLSearchParams({
        filter: `metric.type="${type}"`, 'interval.startTime': start.toISOString(), 'interval.endTime': end.toISOString(),
        'aggregation.alignmentPeriod': `${days * 86400}s`, 'aggregation.perSeriesAligner': 'ALIGN_SUM',
        'aggregation.crossSeriesReducer': 'REDUCE_SUM', 'aggregation.groupByFields': 'metric.labels.model',
      });
      const d = await api('GET', `https://monitoring.googleapis.com/v3/projects/${project}/timeSeries?${q}`).catch(e => (/Cannot find metric/.test(e.message) ? {} : Promise.reject(e)));
      return (d.timeSeries || []).map(t => [t.metric.labels.model || '(unknown)', (t.points || []).reduce((n, p) => n + Number(p.value.int64Value || 0), 0)]);
    };
    const q = new URLSearchParams({ filter: 'metric.type = starts_with("generativelanguage.googleapis.com/quota/")', pageSize: '1000' });
    const types = ((await api('GET', `https://monitoring.googleapis.com/v3/projects/${project}/metricDescriptors?${q}`)).metricDescriptors || [])
      .map(m => m.type).filter(t => /input_token_count\/usage$/.test(t));
    const models = {};
    const add = (model, key, n) => { const m = models[model] = models[model] || { model, input: 0, output: 0 }; m[key] += n; };
    for (const [model, n] of await series('generativelanguage.googleapis.com/generate_content_usage_output_token_count')) add(model, 'output', n);
    for (const list of await Promise.all(types.map(series))) for (const [model, n] of list) add(model, 'input', n);
    return Object.values(models).sort((a, b) => (b.input + b.output) - (a.input + a.output));
  }

  async function usageReport(a) {
    const days = Math.min(42, Math.max(1, Number(a.days || 30))); // Monitoring keeps these metrics about six weeks
    const all = await projects();
    const list = a.project ? all.filter(p => p.id === a.project) : all.filter(p => p.billing);
    if (a.project && !list.length) die(`no project ${a.project} (see: aistudio projects)`);
    const bill = await Promise.all(list.map(p => api('GET', `https://cloudbilling.googleapis.com/v1/projects/${p.id}/billingInfo`).catch(() => ({}))));
    return Promise.all(list.map(async (p, i) => {
      const account = (bill[i].billingAccountName || '').replace('billingAccounts/', '');
      const out = { project: p.id, name: p.name, billing: p.billing, gemini: p.gemini, days,
        reportUrl: account ? `https://console.cloud.google.com/billing/${account}/reports;projects=${p.id}` : null };
      if (!p.gemini) return { ...out, models: [] };
      try { return { ...out, models: await tokens(p.id, days) }; } catch (e) { return { ...out, models: [], error: e.message }; }
    }));
  }

  async function create(a) {
    const project = projectArg(a), name = a.name;
    if (!name || name.length > 63 || /[\n\r]/.test(name)) die('usage: aistudio create --project <id> --name "Key name" (max 63 characters)');
    const svc = await api('GET', `https://serviceusage.googleapis.com/v1/projects/${project}/services/${GEMINI}`);
    if (svc.state !== 'ENABLED') die(`the Gemini API is not enabled in ${project}: enable "Generative Language API" there first, or use a Gemini project (see: aistudio projects)`);
    if (DRY) { log(`  would create key "${name}" in ${project}, restricted to ${GEMINI}`); return null; }
    const key = await wait(await api('POST', keysUrl(project), { displayName: name, restrictions: { apiTargets: [{ service: GEMINI }] } }));
    const uid = key.uid || key.name.split('/').pop();
    const ks = await api('GET', `${keysUrl(project)}/${uid}/keyString`);
    log(`  ✓ created "${name}" (${uid}) in ${project}, Gemini API only`);
    log(`  key: ${ks.keyString}`);
    log('  (shown once here; later: aistudio key-string)');
    return { project, uid, name, keyString: ks.keyString };
  }

  async function del(a) {
    const project = projectArg(a), uid = uidArg(a);
    const key = await api('GET', `${keysUrl(project)}/${uid}`);
    if (DRY) { log(`  would delete "${key.displayName}" (${uid}) in ${project}; it can be restored for 30 days`); return null; }
    await wait(await api('DELETE', `${keysUrl(project)}/${uid}`));
    log(`  ✓ deleted "${key.displayName}" (${uid}); undo within 30 days: aistudio restore ${uid} --project ${project}`);
    return { project, uid, deleted: true };
  }

  async function restore(a) {
    const project = projectArg(a), uid = uidArg(a);
    if (DRY) { log(`  would restore ${uid} in ${project}`); return null; }
    await wait(await api('POST', `${keysUrl(project)}/${uid}:undelete`, {}));
    log(`  ✓ restored ${uid}`);
    return { project, uid, restored: true };
  }

  async function restrict(a) {
    const project = projectArg(a), uid = uidArg(a);
    const services = String(a.services || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!services.length || services.some(s => !/^[a-z0-9.-]+\.googleapis\.com$/.test(s))) die('--services must list APIs like generativelanguage.googleapis.com');
    const key = await api('GET', `${keysUrl(project)}/${uid}`);
    const before = ((key.restrictions || {}).apiTargets || []).map(t => t.service);
    log(`  "${key.displayName}": ${before.length ? before.join(', ') : 'no API restriction'} → ${services.join(', ')}`);
    if (DRY) { log('  (dry run: not changed)'); return null; }
    // keep the application restriction (Android apps, websites, IPs) that may already be set
    await wait(await api('PATCH', `${keysUrl(project)}/${uid}?updateMask=restrictions`, { restrictions: { ...(key.restrictions || {}), apiTargets: services.map(service => ({ service })) } }));
    log('  ✓ restriction saved');
    return { project, uid, services };
  }

  async function keyString(a) {
    const project = projectArg(a), uid = uidArg(a);
    const ks = await api('GET', `${keysUrl(project)}/${uid}/keyString`);
    log(`  ${ks.keyString}`);
    return { project, uid, keyString: ks.keyString };
  }

  return async (sub, a) => {
    if (sub === 'projects') {
      const r = await projects();
      for (const p of r) log(`  ${p.id.padEnd(32)} ${(p.gemini ? 'Gemini on' : 'Gemini off').padEnd(10)} ${p.billing == null ? 'billing ?  ' : p.billing ? 'billing on ' : 'billing off'}  ${p.keys ?? '?'} key(s)  ${p.name}`);
      return r;
    }
    if (sub === 'keys') {
      const r = await keys(a);
      for (const k of r) {
        const use = k.usage7d ? `${k.usage7d.requests} req/7d${k.usage7d.errors ? `, ${k.usage7d.errors} errors` : ''}` : 'usage ?';
        log(`  ${k.project.padEnd(32)} ${k.uid}  ${(k.deleted ? 'deleted ' + k.deleted : k.unrestricted ? '! UNRESTRICTED' : k.gemini ? 'Gemini' : k.targets.length + ' APIs').padEnd(18)} ${use.padEnd(22)} ${k.name}`);
      }
      return r;
    }
    if (sub === 'usage') {
      const r = await usageReport(a);
      for (const p of r) {
        log(`■ ${p.name} (${p.project}) · ${p.days} hari${p.billing ? '' : ' · billing off'}${p.reportUrl ? '\n  biaya: ' + p.reportUrl : ''}`);
        if (!p.gemini) { log('  Gemini API tidak aktif'); continue; }
        if (p.error) { log('  ! ' + p.error); continue; }
        if (!p.models.length) log('  belum ada pemakaian Gemini');
        for (const m of p.models) log(`  ${m.model.padEnd(28)} input ${String(m.input.toLocaleString('id-ID')).padStart(12)}  output ${String(m.output.toLocaleString('id-ID')).padStart(12)} token`);
      }
      return r;
    }
    if (sub === 'create') return create(a);
    if (sub === 'delete') return del(a);
    if (sub === 'restore') return restore(a);
    if (sub === 'restrict') return restrict(a);
    if (sub === 'key-string') return keyString(a);
    die('usage: aistudio <projects|keys|usage|create|delete|restore|restrict|key-string> ... (gpc-cli help)');
  };
};
