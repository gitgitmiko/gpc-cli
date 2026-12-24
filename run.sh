#!/usr/bin/env bash
# Run gpc-cli (headless Play Console publishing).
#
#   ./run.sh                     status of all apps, then publish every app whose changes are ready
#   ./run.sh login [facebook]    sign in once (opens a normal Chrome window); facebook = Meta for Developers
#   ./run.sh status [pkg...]     status only
#   ./run.sh publish [pkg...]    publish ready changes (all apps when no package is given)
#   ./run.sh review [pkg...]     send unsent changes for review (all apps when no package is given)
#   ./run.sh dry                 show what would be published, click nothing
#   ./run.sh issues [pkg...]     policy issues / rejections with evidence and how to fix
#   ./run.sh create --name "App" --package com.x.y [--lang en-GB] [--game] [--paid] --accept-declarations [--dry-run]
#   ./run.sh admob list | units <pkg> | setup <pkg> --formats banner,rewarded [--out admob.properties]
#   ./run.sh adsense sites | check <domain> | add-site|verify|request-review <domain> | units | create-unit --name n [--type display]
#   ./run.sh search sites | inspect <url> | request-index <url> | sitemaps <domain> | sitemap-add <sitemap-url>
#   ./run.sh meta apps | create --name "App" | basic <app-id> [--privacy-url u ...] | android <app-id> --package p | live <app-id> on|off
#   ./run.sh fb token --app <id> --headed | pages | reels|stats|recaption --page <id|name> [--max 1]   Page Reels
#   ./run.sh aistudio projects | keys | create --project p --name n | delete <uid> --project p   Gemini API keys
#   ./run.sh threads me | post --text t [--image u] [--link u] | schedule --at "Y-M-D H:M" --text t | queue | posts | replies <id>
#   ./run.sh cf verify | zones | security <domain> | rules <domain> | events <domain> [--path /sitemap.xml] | dns <domain>
#   ./run.sh gcp projects | info --project p | create --project id --name n [--firebase] | apps | auth | users | firestore | logs | fcm   Google Cloud / Firebase
#   ./run.sh rollout <pkg> [--tracks alpha,beta,production]   confirm draft releases, then ./run.sh review <pkg>
#   ./run.sh listing <cmd> <pkg> ...  app name, descriptions, graphics (./run.sh listing help)
#   ./run.sh content <pkg> [--only a,b]  App content declarations from declarations/<pkg>.json (--status to check)
#   ./run.sh tracks <pkg> [lists]   all tracks: countries (all) + testers (default e-mail list from $GPC_TESTER_LIST)
#   ./run.sh setup <pkg>            what is still missing before the app can be released
#   ./run.sh release <pkg> --aab f.aab [--mapping m.txt]  upload to internal, assign alpha/beta/production
#   ./run.sh ds-fix <pkg> [preset]  Data safety: export CSV, apply preset (default admob), upload, submit for review
#
# Extra options are passed through: --headed --json --refresh --dry-run
set -euo pipefail
DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
# gpc sends 8 MB upload chunks with a ~38 s timeout each: on a slow uplink (<220 KB/s) every chunk times out.
# 1 MB chunks (31 s timeout) still work down to ~35 KB/s. Override by exporting GPC_UPLOAD_CHUNK_SIZE yourself.
export GPC_UPLOAD_CHUNK_SIZE="${GPC_UPLOAD_CHUNK_SIZE:-1048576}"
export GPC_UPLOAD_TIMEOUT="${GPC_UPLOAD_TIMEOUT:-1800000}"
cd "$DIR"

# node from nvm when this runs outside an interactive shell (cron, ssh)
if ! command -v node >/dev/null 2>&1; then
  export NVM_DIR="$HOME/.nvm"; [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
fi
command -v node >/dev/null || { echo "node not found" >&2; exit 1; }
[ -d node_modules/playwright-core ] || npm install --silent

CLI=(node "$DIR/gpc-cli.js")
cmd="${1:-auto}"; [ $# -gt 0 ] && shift

# package arguments (not starting with --) decide between named apps and --all
has_pkg() { for a in "$@"; do [[ "$a" != --* ]] && return 0; done; return 1; }
scope() { if has_pkg "$@"; then echo "$@"; else echo --all "$@"; fi; }

case "$cmd" in
  login)   exec "${CLI[@]}" login "$@" ;;
  status)  exec "${CLI[@]}" status "$@" ;;
  publish) exec "${CLI[@]}" publish $(scope "$@") ;;
  review)  exec "${CLI[@]}" send-review $(scope "$@") ;;
  dry)     exec "${CLI[@]}" publish --all --dry-run "$@" ;;
  issues)  exec "${CLI[@]}" issues "$@" ;;
  managed) exec "${CLI[@]}" managed "$@" ;;
  listing) exec "${CLI[@]}" listing "$@" ;;
  create)  exec "${CLI[@]}" create "$@" ;;
  admob)   exec "${CLI[@]}" admob "$@" ;;
  adsense) exec "${CLI[@]}" adsense "$@" ;;
  search)  # Google rejects Request indexing from headless Chrome: run it headed, on a virtual display when there is none
           if [ "${1:-}" = request-index ]; then
             [ -z "${DISPLAY:-}" ] && command -v xvfb-run >/dev/null && exec xvfb-run -a "${CLI[@]}" search "$@" --headed
             exec "${CLI[@]}" search "$@" --headed
           fi
           exec "${CLI[@]}" search "$@" ;;
  cf)      exec "${CLI[@]}" cf "$@" ;;
  threads) exec "${CLI[@]}" threads "$@" ;;
  gcp)     exec "${CLI[@]}" gcp "$@" ;;
  aistudio) exec "${CLI[@]}" aistudio "$@" ;;
  fb)      exec "${CLI[@]}" fb "$@" ;;
  meta)    exec "${CLI[@]}" meta "$@" ;;
  rollout) exec "${CLI[@]}" rollout "$@" ;;
  content) p="$1"; shift; f="$DIR/declarations/$p.json"
           if [[ " $* " == *" --status "* ]]; then exec "${CLI[@]}" app-content "$p" "$@"; fi
           [ -f "$f" ] || { echo "missing $f (copy presets/declarations-example.json)" >&2; exit 1; }
           exec "${CLI[@]}" app-content "$p" --file "$f" "$@" ;;
  tracks)  p="$1"; l="${2:-${GPC_TESTER_LIST:-andix}}"; shift $(( $# >= 2 ? 2 : 1 ))
           "${CLI[@]}" track-setup "$p" --track production --countries all "$@"
           "${CLI[@]}" track-setup "$p" --track internal --testers "$l" "$@"
           "${CLI[@]}" track-setup "$p" --track alpha --countries all --testers "$l" "$@"
           exec "${CLI[@]}" track-setup "$p" --track beta --countries all "$@" ;;
  setup)   exec "${CLI[@]}" setup-status "$@" ;;
  release) exec "${CLI[@]}" release "$@" ;;
  ds-fix)
    pkg="${1:?usage: ./run.sh ds-fix <pkg> [preset]}"; preset="${2:-admob}"
    mkdir -p "$DIR/data-safety"; base="$DIR/data-safety/$pkg"
    "${CLI[@]}" data-safety-export "$pkg" --out "$base.csv"
    "${CLI[@]}" data-safety-preset "$base.csv" --preset "$preset" --out "$base.$preset.csv"
    "${CLI[@]}" data-safety-update "$pkg" --file "$base.$preset.csv"
    "${CLI[@]}" send-review "$pkg"
    "${CLI[@]}" issues "$pkg" ;;
  auto)
    set +e
    "${CLI[@]}" publish --all "$@"; rc=$?
    case $rc in
      0) echo "== done" ;;
      3) echo "== session expired: run ./run.sh login" ;;
      *) echo "== finished with errors (exit $rc), screenshots in ~/.config/gpc-cli/" ;;
    esac
    exit $rc ;;
  -h|--help|help) sed -n '2,28p' "$DIR/run.sh" | sed 's/^# \{0,1\}//' ;;
  *) echo "unknown command: $cmd (see ./run.sh help)" >&2; exit 1 ;;
esac
