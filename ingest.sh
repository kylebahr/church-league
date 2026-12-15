#!/usr/bin/env bash
# Weekly ingest. This is the only command you run.
#
#   ./ingest.sh                          # grab the newest DK export from ~/Downloads
#   ./ingest.sh ~/Downloads/foo.csv      # use a specific file
#   ./ingest.sh --week 3                 # force the week number
#   ./ingest.sh --link https://...       # record this week's contest link
#   ./ingest.sh --no-push                # build and commit locally, do not deploy
#   ./ingest.sh --dry                    # show what would happen, change nothing
#   ./ingest.sh --review                 # hold it: branch + test email to the commissioner only
#   ./ingest.sh champ.csv toilet.csv     # a playoff week: one export per bracket contest, merged
#
# REVIEW MODE is also on whenever the file .review-hold exists in the repo
# (touch .review-hold / rm .review-hold), so the unattended watcher respects it.
# The week is committed to a review/week-N branch, which deploys nothing and
# emails nobody; a test standings email goes to the commissioner alone, and the
# site is built locally in site/. Nothing reaches the league until
# scripts/release-week.sh puts that commit on main.
#
# It figures out the week number, copies the CSV into data/weeks/, rebuilds the
# site, commits, and pushes. GitHub Actions deploys and the site is live in ~60s.

set -euo pipefail
cd "$(dirname "$0")"

CSV=""; CSV2=""; WEEK=""; LINK=""; PUSH=1; DRY=0; UNATTENDED=0; NOEMAIL=0; REVIEW=0; NOREVIEW=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --week)       WEEK="$2"; shift 2 ;;
    --link)       LINK="$2"; shift 2 ;;
    --no-push)    PUSH=0; shift ;;
    --dry)        DRY=1; shift ;;
    --unattended) UNATTENDED=1; shift ;;
    --no-email)   NOEMAIL=1; shift ;;
    --review)     REVIEW=1; shift ;;
    --no-review)  NOREVIEW=1; shift ;;
    -h|--help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*)        echo "unknown flag: $1" >&2; exit 1 ;;
    *)         if [[ -z "$CSV" ]]; then CSV="$1"; else CSV2="$1"; fi; shift ;;
  esac
done

SEASON=$(node -e "console.log(require('./data/league.json').season)")
[[ -f .review-hold && $NOREVIEW -eq 0 ]] && REVIEW=1
if [[ -f .review-pending && $DRY -eq 0 ]]; then
  echo "A week is already waiting for review: $(cat .review-pending)." >&2
  echo "Release it (scripts/release-week.sh) or discard it (scripts/release-week.sh --discard) first." >&2
  exit 7
fi

# --- find the CSV -----------------------------------------------------------
if [[ -z "$CSV" ]]; then
  CSV=$(ls -t "$HOME"/Downloads/contest-standings-*.csv 2>/dev/null | head -1 || true)
  if [[ -z "$CSV" ]]; then
    echo "No contest-standings-*.csv found in ~/Downloads."
    echo "Download it from the DK contest page (GameCenter -> Export Lineups to CSV),"
    echo "or pass the path: ./ingest.sh /path/to/file.csv"
    exit 1
  fi
  echo "Using newest export: $CSV"
fi
[[ -f "$CSV" ]] || { echo "No such file: $CSV" >&2; exit 1; }

# --- a playoff week arrives as two exports: merge them into one week --------
# Each bracket has its own DK contest so it sees its own leaderboard. Scoring
# does not care: scripts/merge-week.mjs builds one DK-format file, ownership
# recomputed over all 17, wrong-contest and double entries resolved and noted.
MERGE_NOTES=""; RAW1=""; RAW2=""
if [[ -n "$CSV2" ]]; then
  [[ -f "$CSV2" ]] || { echo "No such file: $CSV2" >&2; exit 1; }
  RAW1="$CSV"; RAW2="$CSV2"
  MERGED="$(mktemp -t cl-merged).csv"
  echo "Merging two bracket exports:"
  MOUT="$(node scripts/merge-week.mjs "$MERGED" "$CSV" "$CSV2")" || { echo "Merge failed." >&2; exit 1; }
  printf '%s\n' "$MOUT"
  MERGE_NOTES="$(printf '%s\n' "$MOUT" | grep '^NOTE:' || true)"
  CSV="$MERGED"
fi

# --- sanity-check it before it touches the repo ------------------------------
node -e "
  const fs=require('fs');
  import('./scripts/lib/csv.mjs').then(m=>{
    const d=m.parseContestStandings(fs.readFileSync(process.argv[1],'utf8'));
    const roster=require('./data/league.json').members.map(x=>x.username.toLowerCase());
    const unknown=d.entries.filter(e=>!roster.includes(e.username.toLowerCase())).map(e=>e.username);
    console.log('  entries: '+d.entries.length+'  players: '+d.players.length);
    if(unknown.length) console.log('  NOT ON ROSTER: '+unknown.join(', '));
    if(d.entries.length===0) process.exit(1);
  }).catch(e=>{ console.error('  CSV rejected: '+e.message); process.exit(1); });
" "$CSV"

# --- decide the week --------------------------------------------------------
if [[ -z "$WEEK" ]]; then
  WEEK=$(node -e "
    const fs=require('fs');
    const dir='data/weeks';
    const have=new Set(fs.existsSync(dir)?fs.readdirSync(dir).map(f=>{
      const m=f.match(/^${SEASON}-w(\d{1,2})\.csv$/i); return m?Number(m[1]):null;
    }).filter(Boolean):[]);
    for(let w=1;w<=18;w++) if(!have.has(w)) { console.log(w); break; }
  ")
  echo "Next unfilled week: $WEEK"
fi
[[ "$WEEK" =~ ^[0-9]+$ ]] || { echo "Bad week number: $WEEK" >&2; exit 1; }

DEST=$(printf "data/weeks/%s-w%02d.csv" "$SEASON" "$WEEK")
if [[ -f "$DEST" && $DRY -eq 0 ]]; then
  if [[ $UNATTENDED -eq 1 ]]; then
    # Never silently replace a week that already scored and already emailed.
    echo "Week $WEEK already ingested. Refusing to overwrite unattended."
    exit 3
  fi
  read -r -p "$DEST already exists. Overwrite week $WEEK? [y/N] " ok
  [[ "$ok" == "y" || "$ok" == "Y" ]] || { echo "Aborted."; exit 1; }
fi

# Unattended runs must not act on a file that is not this league's contest -
# ingesting the wrong CSV would score it AND email 17 people. Require most of
# the roster to appear in the export before touching anything.
if [[ $UNATTENDED -eq 1 ]]; then
  node -e "
    const fs=require('fs');
    import('./scripts/lib/csv.mjs').then(m=>{
      const d=m.parseContestStandings(fs.readFileSync(process.argv[1],'utf8'));
      const roster=require('./data/league.json').members.map(x=>x.username.toLowerCase());
      const names=d.entries.map(e=>e.username.toLowerCase());
      const hit=roster.filter(u=>names.includes(u)).length;
      const need=Math.ceil(roster.length*0.7);
      console.log('  roster match: '+hit+' of '+roster.length+' (need '+need+')');
      if(hit<need){ console.error('  Not this league\'s contest. Ignoring.'); process.exit(4); }
    }).catch(e=>{ console.error('  '+e.message); process.exit(4); });
  " "$CSV" || exit 4
fi

if [[ $DRY -eq 1 ]]; then
  echo
  echo "DRY RUN"
  echo "  would copy : $CSV"
  echo "            -> $DEST"
  [[ -n "$LINK" ]] && echo "  would record contest link for week $WEEK"
  echo "  would rebuild, commit$([[ $PUSH -eq 1 ]] && echo ' and push')"
  exit 0
fi

# Review mode works on its own branch cut from the latest main, so main - and
# everything that fires off main - never sees the week until it is released.
if [[ $REVIEW -eq 1 ]]; then
  if ! git diff --quiet || ! git diff --cached --quiet; then
    echo "Review mode needs a clean working tree (uncommitted changes in tracked files)." >&2
    exit 1
  fi
  BRANCH_REVIEW="review/week-$WEEK"
  git fetch -q origin main
  git checkout -q -B "$BRANCH_REVIEW" origin/main
  echo "REVIEW: working on $BRANCH_REVIEW - nothing goes to main or the league."
fi

cp "$CSV" "$DEST"
echo "Copied -> $DEST"

# --- record the contest link ------------------------------------------------
if [[ -n "$LINK" ]]; then
  node -e "
    const fs=require('fs');
    const p='data/contests.json';
    const j=JSON.parse(fs.readFileSync(p,'utf8'));
    j['$SEASON']=j['$SEASON']||{};
    j['$SEASON']['$WEEK']='$LINK';
    fs.writeFileSync(p, JSON.stringify(j,null,2)+'\n');
  "
  echo "Recorded contest link for week $WEEK"
fi

# --- written recap ----------------------------------------------------------
# Tried in review mode, or whenever league.json says "recapStyle": "written".
# It never blocks the ingest: any failure leaves the template recap in place.
STYLE=$(node -e "console.log(require('./data/league.json').recapStyle||'template')")
if [[ $REVIEW -eq 1 || "$STYLE" == "written" ]]; then
  node scripts/write-recap.mjs generate || echo "written recap skipped - template recap stays"
fi

# --- build ------------------------------------------------------------------
node scripts/build.mjs

# --- commit + deploy --------------------------------------------------------
if [[ ! -d .git ]]; then
  echo
  echo "Not a git repo yet, so nothing was pushed. The site is built in site/."
  exit 0
fi

# Stage ONLY what an ingest legitimately changes. Not `git add -A`: the email
# workflow owns data/email-log.json and commits it from CI, and sweeping a stale
# local copy into this commit would overwrite the record of what has been sent
# - which is the only thing stopping a reminder going out twice.
git add "$DEST"
if [[ -n "$RAW1" ]]; then
  # Keep both untouched DK exports too - the permanent record stays verbatim.
  mkdir -p data/weeks/raw
  cp "$RAW1" "$(printf 'data/weeks/raw/%s-w%02d-a.csv' "$SEASON" "$WEEK")"
  cp "$RAW2" "$(printf 'data/weeks/raw/%s-w%02d-b.csv' "$SEASON" "$WEEK")"
  git add data/weeks/raw
fi
[[ -d data/recaps ]] && git add data/recaps
[[ -n "$LINK" ]] && git add data/contests.json
if git diff --cached --quiet; then
  echo "Nothing changed, so nothing to commit."
  exit 0
fi
SUFFIX=""; [[ $NOEMAIL -eq 1 ]] && SUFFIX=" [no-email]"
git commit -q -m "Week $WEEK results$SUFFIX
${MERGE_NOTES:+
$MERGE_NOTES
}
Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
echo "Committed week $WEEK"

if [[ $REVIEW -eq 1 ]]; then
  GH="${CL_GH:-$(command -v gh || echo /usr/local/bin/gh)}"
  COMMISH=$(node -e "console.log(require('./data/league.json').commissioner.email)")
  git push -q --force origin "$BRANCH_REVIEW"
  echo "REVIEW: pushed $BRANCH_REVIEW (a branch: no deploy, no league email)"
  # One standings email, to the commissioner only. --to skips the send log, so
  # the real league send on release is not mistaken for a duplicate.
  if "$GH" workflow run emails.yml --ref "$BRANCH_REVIEW" -f kind=standings -f to="$COMMISH" -f dry=false -f slot=manual; then
    echo "REVIEW: test email requested for the commissioner only"
  else
    echo "REVIEW: could not request the test email - preview is in out/email-standings.html" >&2
  fi
  node scripts/email.mjs standings --dry >/dev/null 2>&1 || true
  printf 'week %s on %s, held %s\n' "$WEEK" "$BRANCH_REVIEW" "$(date '+%a %b %d %H:%M')" > .review-pending
  # Back to main so the watcher's unpushed-work check sees nothing to sync.
  # site/ and out/ are gitignored, so the review build stays on disk.
  git checkout -q main
  echo "REVIEW: held. Look at site/ and the test email, then: scripts/release-week.sh"
  exit 0
fi

if [[ $PUSH -eq 1 ]]; then
  BRANCH=$(git rev-parse --abbrev-ref HEAD)
  # The email workflow commits its send log to main between ingests, so the
  # remote is routinely ahead of this machine. Rebase onto it before pushing -
  # a plain push is rejected every single week. Retry in case a log commit
  # lands in the gap between the pull and the push.
  pushed=0
  for attempt in 1 2 3; do
    if ! git pull --rebase -q origin "$BRANCH"; then
      git rebase --abort 2>/dev/null || true
      echo "Could not rebase onto origin/$BRANCH - resolve by hand; the week is committed locally." >&2
      exit 5
    fi
    # Keep git's own message. Not every rejection is the remote moving -
    # Week 7 sat stranded behind GH007 (private email) while this line
    # reported "remote moved" three times.
    if err="$(git push -q origin "$BRANCH" 2>&1)"; then pushed=1; break; fi
    echo "Push rejected (attempt $attempt) - retrying. git said:"
    printf '%s\n' "$err" | sed 's/^/    /'
    sleep 2
  done
  if [[ $pushed -ne 1 ]]; then
    echo "Push failed after 3 attempts. Week $WEEK is committed locally and the" >&2
    echo "watcher will retry the push on its next run." >&2
    exit 6
  fi
  echo "Pushed. GitHub Actions is deploying - the site is live in about a minute."
else
  echo "Skipped push (--no-push)."
fi
