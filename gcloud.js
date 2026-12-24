'use strict';
// Google Cloud REST calls signed with the gcloud CLI login (gcloud auth login); gcloud is ~/google-cloud-sdk/bin/gcloud
// or $GCLOUD. Shared by aistudio.js and gcp.js.
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');

module.exports = die => {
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
  // project: sent as X-Goog-User-Project, which Firebase Auth and FCM require for user (not service account) logins
  async function api(method, url, body, project) {
    const headers = { Authorization: 'Bearer ' + auth(), 'Content-Type': 'application/json' };
    if (project) headers['X-Goog-User-Project'] = project;
    const r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (j.error) { const e = new Error(`${j.error.status || r.status}: ${j.error.message}`); e.status = j.error.status; throw e; }
    return j;
  }
  return { auth, api };
};
