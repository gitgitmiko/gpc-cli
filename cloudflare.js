'use strict';
// Cloudflare through the official API (api.cloudflare.com), read-only. Token: ~/.config/gpc-cli/cloudflare-token
// (mode 600), a custom API token with Read permissions: Zone, Zone Settings, Bot Management, Firewall Services,
// Analytics, DNS.
//
//   cf verify                       token status and what it can see
//   cf zones                        domains in the account (plan, status)
//   cf security <domain>            settings that decide what bots may fetch: Bot Fight Mode, AI bot blocking,
//                                   security level, browser integrity check, challenge passage, always-HTTPS
//   cf rules <domain>               active custom rules, rate limits and managed rulesets (WAF)
//   cf events <domain> [--path p] [--ua text] [--hours 24]   requests Cloudflare blocked or challenged
//                                   (firewall events), e.g. --path /sitemap.xml --ua Googlebot
//   cf dns <domain>                 DNS records

const fs = require('fs'), path = require('path');

module.exports = ({ log, die, CONF_DIR }) => {
  const API = 'https://api.cloudflare.com/client/v4';
  const TOKEN_FILE = path.join(CONF_DIR, 'cloudflare-token');
  const token = () => {
    if (!fs.existsSync(TOKEN_FILE)) die(`no Cloudflare token: save a read-only API token in ${TOKEN_FILE} (mode 600)`, 3);
    return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  };

  async function cf(p, opts = {}) {
    const r = await fetch(API + p, { ...opts, headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    const j = await r.json().catch(() => ({}));
    if (!j.success && !j.data) {
      const msg = (j.errors || []).map(e => `${e.code}: ${e.message}`).join('; ') || `HTTP ${r.status}`;
      const e = new Error(`Cloudflare ${p.split('?')[0]}: ${msg}`); e.status = r.status; throw e;
    }
    return j;
  }
  const soft = p => cf(p).then(j => j.result).catch(e => ({ _error: e.status === 403 ? 'no permission (add it to the token)' : e.message }));

  async function zoneId(domain) {
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain || '')) die('usage: cf <command> <domain>');
    const z = (await cf(`/zones?name=${encodeURIComponent(domain)}`)).result[0];
    if (!z) die(`zone ${domain} not found (or the token does not cover it)`);
    return z;
  }

  async function verify() {
    const v = await cf('/user/tokens/verify');
    const zones = (await cf('/zones?per_page=50')).result;
    log(`  token ${v.result.status}${v.result.expires_on ? ', expires ' + v.result.expires_on : ''}; sees ${zones.length} zone(s): ${zones.map(z => z.name).join(', ')}`);
    return { status: v.result.status, zones: zones.map(z => z.name) };
  }

  async function zones() {
    const r = (await cf('/zones?per_page=50')).result.map(z => ({ name: z.name, id: z.id, status: z.status, plan: z.plan && z.plan.name, paused: z.paused }));
    for (const z of r) log(`  ${z.name.padEnd(28)} ${z.status.padEnd(8)} ${z.plan}${z.paused ? ' (paused)' : ''}`);
    return r;
  }

  async function security(domain) {
    const z = await zoneId(domain);
    const ids = ['security_level', 'browser_check', 'challenge_ttl', 'always_use_https', 'ssl', 'min_tls_version'];
    const [settings, bots] = await Promise.all([soft(`/zones/${z.id}/settings`), soft(`/zones/${z.id}/bot_management`)]);
    const s = Array.isArray(settings) ? Object.fromEntries(settings.filter(x => ids.includes(x.id)).map(x => [x.id, x.value])) : { _error: settings._error };
    const b = bots && !bots._error ? {
      fight_mode: bots.fight_mode, ai_bots_protection: bots.ai_bots_protection, crawler_protection: bots.crawler_protection,
      sbfm_definitely_automated: bots.sbfm_definitely_automated, sbfm_likely_automated: bots.sbfm_likely_automated,
      sbfm_verified_bots: bots.sbfm_verified_bots, sbfm_static_resource_protection: bots.sbfm_static_resource_protection,
      enable_js: bots.enable_js, is_robots_txt_managed: bots.is_robots_txt_managed,
    } : { _error: bots && bots._error };
    const r = { zone: z.name, plan: z.plan && z.plan.name, settings: s, bots: b };
    log(`  ${z.name} (${r.plan})`);
    for (const [k, v] of Object.entries(s)) log(`  ${k.padEnd(34)} ${JSON.stringify(v)}`);
    for (const [k, v] of Object.entries(b)) if (v !== undefined) log(`  bots.${k.padEnd(29)} ${JSON.stringify(v)}`);
    return r;
  }

  async function rules(domain) {
    const z = await zoneId(domain);
    const list = await soft(`/zones/${z.id}/rulesets`);
    if (list._error) { log('  ! ' + list._error); return { zone: z.name, error: list._error }; }
    const out = [];
    for (const rs of list.filter(x => x.kind === 'zone' || x.kind === 'managed')) {
      const full = await soft(`/zones/${z.id}/rulesets/${rs.id}`);
      const rulesIn = (full && full.rules) || [];
      out.push({ phase: rs.phase, name: rs.name, kind: rs.kind, rules: rulesIn.map(r => ({ action: r.action, enabled: r.enabled !== false, description: r.description || '', expression: r.expression })) });
    }
    for (const rs of out) {
      log(`  ■ ${rs.phase} · ${rs.name} (${rs.rules.length} rule(s))`);
      for (const r of rs.rules) log(`    ${r.enabled ? '' : '(off) '}${r.action.padEnd(16)} ${(r.description || r.expression || '').slice(0, 110)}`);
    }
    if (!out.length) log('  (no custom rules or rulesets on this zone)');
    return { zone: z.name, rulesets: out };
  }

  // Firewall events (GraphQL Analytics): every request Cloudflare blocked, challenged or managed, with the rule source
  async function events(domain, a) {
    const z = await zoneId(domain);
    const hours = Math.min(72, Math.max(1, Number(a.hours || 24)));
    const since = new Date(Date.now() - hours * 3600e3).toISOString(), until = new Date().toISOString();
    const filter = { datetime_geq: since, datetime_leq: until };
    if (a.path) filter.clientRequestPath = a.path;
    if (a.ua) filter.userAgent_like = `%${a.ua}%`;
    const query = `query($zone: String!, $filter: FirewallEventsAdaptiveFilter_InputObject!) {
      viewer { zones(filter: { zoneTag: $zone }) {
        firewallEventsAdaptive(filter: $filter, limit: 100, orderBy: [datetime_DESC]) {
          datetime action source ruleId clientRequestPath clientRequestHTTPHost userAgent clientIP clientCountryName clientAsn
        } } } }`;
    const r = await fetch(API + '/graphql', { method: 'POST', headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables: { zone: z.id, filter } }) });
    const j = await r.json();
    if (j.errors && j.errors.length) throw new Error('Cloudflare analytics: ' + j.errors.map(e => e.message).join('; '));
    const ev = ((j.data.viewer.zones[0] || {}).firewallEventsAdaptive || []);
    log(`  ${ev.length} event(s) in the last ${hours} h${a.path ? ' for ' + a.path : ''}${a.ua ? ' with UA ~ ' + a.ua : ''}`);
    for (const e of ev.slice(0, 50)) log(`  ${e.datetime.slice(0, 16)} ${e.action.padEnd(16)} ${e.source.padEnd(14)} ${e.clientRequestHTTPHost}${e.clientRequestPath}  ${e.clientCountryName} AS${e.clientAsn}  ${(e.userAgent || '').slice(0, 60)}`);
    return { zone: z.name, hours, events: ev };
  }

  async function dns(domain) {
    const z = await zoneId(domain);
    const r = (await cf(`/zones/${z.id}/dns_records?per_page=200`)).result.map(d => ({ type: d.type, name: d.name, content: d.content, proxied: d.proxied }));
    for (const d of r) log(`  ${d.type.padEnd(6)} ${d.name.padEnd(36)} ${d.proxied ? 'proxied' : 'dns-only'}  ${d.content}`);
    return r;
  }

  return async (sub, a) => {
    if (sub === 'verify') return verify();
    if (sub === 'zones') return zones();
    if (sub === 'security') return security(a.key);
    if (sub === 'rules') return rules(a.key);
    if (sub === 'events') return events(a.key, a);
    if (sub === 'dns') return dns(a.key);
    die('usage: cf <verify|zones|security|rules|events|dns> [domain] ... (gpc-cli help)');
  };
};
