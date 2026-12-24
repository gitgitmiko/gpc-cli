# gpc-cli

Headless automation for the parts of **Google Play Console**, **AdMob** and **AdSense** that the official
Play Developer API does not cover: publishing ready changes, sending changes for review, managed publishing,
App content declarations, Data safety, store listing graphics, creating apps, AdMob apps/ad units, AdSense sites/units
and Search Console (URL inspection, Request indexing, sitemaps).

It drives a real Google Chrome with Playwright, using a Chrome profile you sign in to once by hand.
For uploads and track assignment it works alongside the `gpc` CLI CLI / Play Developer API.

## Requirements

- Linux, Node.js 20+, Google Chrome (`/usr/bin/google-chrome`, or set `GPC_PUBLISH_CHROME`)
- Python 3 + Pillow (only for `listing frame`)
- `npm install`

## Sign in (once)

```bash
./run.sh login
```

A normal Chrome window opens. Sign in to the Google account that owns the Play developer account
(type the password yourself). The session is stored in `~/.config/gpc-cli/chrome-profile/` on your machine;
nothing is stored in this folder. **Never commit that profile**: it holds your Google session cookies.
For the `meta` commands, run `./run.sh login facebook` once as well (same profile, Facebook session).

## Common commands

```bash
./run.sh status [pkg...]          # what is in review / ready to publish
./run.sh publish [pkg...]         # publish ready changes
./run.sh review [pkg...]          # send unsent changes for review (--restart-review to replace a running review)
./run.sh managed on|off <pkg...|--all>
./run.sh issues [pkg...]          # policy issues with evidence
./run.sh setup <pkg>              # what is still missing before release
./run.sh create --name "App" --package com.example.app --accept-declarations [--dry-run]
./run.sh content <pkg> [--scan|--status|--only a,b]   # App content from declarations/<pkg>.json
./run.sh ds-fix <pkg> [preset]    # Data safety from presets/<preset>.json
./run.sh listing help             # titles, descriptions, images, framed screenshots
./run.sh admob list | units <pkg> | setup <pkg> --formats banner,rewarded
./run.sh search sites | inspect <url> | request-index <url> | sitemaps <domain> | sitemap-add <sitemap-url>
./run.sh meta apps | create --name "App" | basic <app-id> [--privacy-url u --deletion-url u --category c --icon f.png] | android <app-id> --package p [--key-hash SHA-1] | live <app-id> on|off
./run.sh fb token --app <app-id> --headed | pages | reels --page <id|name> [--max 1] [--min-views 2000] | stats --page p | recaption --page p   # Facebook Page Reels
./run.sh threads me | post --text t [--image u,u] [--first-reply t] [--topic "Valorant"] | schedule --at "Y-M-D H:M" ... | queue | posts | replies <id> | reply <id> --text t
./run.sh cf verify | zones | security <domain> | rules <domain> | events <domain> [--path /sitemap.xml] [--ua Googlebot] | dns <domain>
./run.sh gcp projects | info --project p | create --project id --name n [--firebase] | apps | auth | users | firestore [--path c/d] | logs | fcm --topic t --title t --text b
./run.sh aistudio projects | keys [--project p] | usage [--days 30] | create --project p --name n | delete|restore|key-string <uid> --project p | restrict <uid> --project p --services a,b
./run.sh adsense sites | check <domain> | add-site|verify|request-review <domain> | auto-optimize <domain> on|off | units | create-unit --name n
```

Extra options: `--headed` (show the browser), `--dry-run`, `--json`, `--refresh`.

## Facebook Page Reels

`fb reels` posts the most viewed whatif-automation Shorts (`../whatif-automation/data/analytics/videos.json`, over
`--min-views`) that are not posted yet, as Reels through the Graph API. The video comes from `runs/<run>/final.mp4`,
or is downloaded from YouTube with yt-dlp (needs ffmpeg on PATH). Page tokens live in `~/.config/gpc-cli/fb-pages.json`
(mode 600), the posted list in `~/.config/gpc-cli/fb-reels.json`.

### Sharing Reels to Facebook groups (by hand)

Meta has no API for posting to groups, and automated posting to many groups is spam to Facebook (the account behind
the Page, Meta Developers and Business Suite would be at risk), so gpc-cli does **not** post to groups. `fb groups`
keeps your own list of groups (name, URL, promotion rules, how many days between shares) and a log of which Reel went
to which group; `fb reel-info <fb-video>` gives a Reel's title, description and link for a caption. The dashboard
(Sosmed → Facebook → Bagikan ke grup) writes discussion-style captions and lets you copy, open the group and post yourself.

## Threads

`threads` posts to Threads through the official Threads API (Meta app "gitgitmiko Threads", use case "Access the Threads
API"). Credentials: `~/.config/gpc-cli/threads-app.json` (Threads app id, secret, redirect URI) and the account token in
`~/.config/gpc-cli/threads.json` (60 days, renewed daily by cron), both mode 600. Connect from the dashboard (Sosmed →
Threads → Hubungkan Threads; the OAuth callback is `https://dashboard.gitgitmiko.my.id/agen/api/threads/callback`) or with
`threads auth-url` + `threads auth --code`. While the app is in Development only Threads Testers can connect. Scheduled
posts live in `~/.config/gpc-cli/threads-queue.json`; cron runs `threads run-due` every 5 minutes. Images must be public
JPEG/PNG URLs. `--topic` sets the post's topic tag (1–50 characters, no `.` or `&`), which puts it in that topic's feed.

## Cloudflare (read-only)

`cf` reads Cloudflare through the official API with a custom API token that only has Read permissions (Zone, Zone
Settings, Bot Management, Firewall Services, Analytics, DNS), saved in `~/.config/gpc-cli/cloudflare-token` (mode 600).
`security` shows the bot settings (Bot Fight Mode, AI bot blocking, security level), `rules` the WAF/custom rules, and
`events` the requests Cloudflare blocked or challenged (GraphQL firewall events), e.g. `--path /sitemap.xml --ua Googlebot`.
It changes nothing.

## Gemini / AI Studio API keys

`aistudio` manages API keys through the official Google Cloud APIs (API Keys, Service Usage, Cloud Billing, Cloud
Monitoring), not the AI Studio web page (it refuses automated browsers). It needs the Google Cloud CLI signed in once:
`~/google-cloud-sdk/bin/gcloud auth login --no-launch-browser` (or set `GCLOUD`). `keys` lists every project's keys with
their API restriction and 7-day request/error counts; `create` makes a key restricted to `generativelanguage.googleapis.com`
and prints it once; `delete` keeps the key restorable for 30 days (`restore`). `usage` shows Gemini input and output
tokens per model for projects with billing on (Cloud Monitoring keeps about six weeks); the cost itself is only in Cloud
Billing reports (link printed per project), since the API has no cost data without a BigQuery billing export. Key values are only printed by `create`
and `key-string`.

## Google Cloud / Firebase projects

`gcp` reads and manages Google Cloud projects through the official APIs (Resource Manager, Service Usage, Cloud Billing,
Firebase Management, Identity Toolkit, Firestore, Cloud Logging, FCM), signed with the same gcloud login as `aistudio`.
`info` summarises a project; `create --firebase` makes a new project and adds Firebase (then `add-android`, `add-sha`
and `android-config` for the app's `google-services.json`); `users` hides most of each e-mail; `firestore` lists
collections, documents (`--path users`) or one document (`--path users/<id>`); `fcm --data '{"k":"v"}'` sends a data-only message (for apps that show it themselves); `fcm --dry-run` only validates the
message. Every change supports `--dry-run`. The Auth password-hash key is never printed, and `android-config` writes
the file instead of printing it. Firebase calls send `X-Goog-User-Project`, which they need with a user login.

## Per-app data (kept local, git-ignored)

| Folder | Contents |
|---|---|
| `declarations/<pkg>.json` | App content answers (start from `presets/declarations-example.json`) |
| `data-safety/` | Exported / generated Data safety CSVs |
| `store/<pkg>/` | Raw captures, `captions.json`, generated listing images |

Checkboxes that make a legal statement (for example children's privacy law certification) are only ticked
when your declarations file says so; the tool stops instead of ticking them on its own.

## Security

- No credentials live in this repository. Google sign-in is the local Chrome profile; the `gpc` CLI uses its own
  service-account file outside this folder.
- `.gitignore` excludes per-app data, images, keys, keystores and credential files.

## Disclaimer

Not affiliated with Google. Play Console / AdMob / AdSense pages change; selectors may need updating.
Use on your own accounts and follow Google's terms of service.
