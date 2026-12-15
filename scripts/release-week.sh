#!/usr/bin/env bash
# Releases a week that ingest.sh held for review (see "REVIEW MODE" in ingest.sh).
#
#   scripts/release-week.sh             # put the held week on main: site deploys, league email goes out
#   scripts/release-week.sh --discard   # throw the held week away (re-export and ingest again)
#   scripts/release-week.sh --status    # what is waiting, if anything
#   scripts/release-week.sh --site-only # publish the site, HOLD the league email;
#                                       # check the live site, then scripts/send-standings.sh
#
# Releasing is the moment the league sees it: the push to main deploys the site
# and deploy.yml sends the standings email to everyone, exactly as a normal
# ingest would have.

set -euo pipefail
cd "$(dirname "$0")/.."

if [[ ! -f .review-pending ]]; then
  echo "Nothing is held for review."
  exit 0
fi
PENDING="$(cat .review-pending)"
BR="$(sed -n 's/.* on \(review\/week-[0-9]*\),.*/\1/p' .review-pending)"
[[ -n "$BR" ]] || { echo "Cannot read .review-pending: $PENDING" >&2; exit 1; }

SITE_ONLY=0
[[ "${1:-}" == "--site-only" ]] && { SITE_ONLY=1; shift; }
case "${1:-release}" in
  --status)
    echo "Held: $PENDING"
    git log --oneline -1 "$BR" 2>/dev/null | sed 's/^/  commit: /' || true
    exit 0 ;;
  --discard)
    git checkout -q main
    git branch -D "$BR" 2>/dev/null || true
    git push -q origin --delete "$BR" 2>/dev/null || true
    rm -f .review-pending
    echo "Discarded $BR. The league saw nothing. Re-ingest when ready."
    exit 0 ;;
esac

if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "Uncommitted changes in tracked files - commit or stash them first." >&2
  exit 1
fi

echo "Releasing: $PENDING"
git checkout -q main
git fetch -q origin main
# Every commit on the review branch, oldest first: the week itself, plus any
# review fixes (a written recap, a ruling) made while it was held.
COMMITS="$(git rev-list --reverse "$(git merge-base origin/main "$BR")..$BR")"
pushed=0
for attempt in 1 2 3; do
  git pull --rebase -q origin main
  for c in $COMMITS; do
    # Already on main (a retry after a push that half-worked)? Do not apply twice.
    if ! git log --format=%s -30 | grep -qxF "$(git log --format=%s -1 "$c")"; then
      git cherry-pick "$c" >/dev/null
    fi
  done
  # Site-only: a final empty commit tagged [no-email]. deploy.yml reads the
  # pushed head commit's message and skips the standings email for it.
  if [[ $SITE_ONLY -eq 1 ]] && ! git log --format=%s -1 | grep -q '\[no-email\]'; then
    git commit -q --allow-empty -m "Publish $(sed 's/ on .*//' .review-pending) site, email held [no-email]"
  fi
  if git push -q origin main; then pushed=1; break; fi
  echo "Push rejected (attempt $attempt), retrying."
  sleep 2
done
[[ $pushed -eq 1 ]] || { echo "Could not push to main. The week is committed locally; run this again." >&2; exit 6; }

node scripts/build.mjs >/dev/null
git branch -D "$BR" >/dev/null 2>&1 || true
git push -q origin --delete "$BR" 2>/dev/null || true
rm -f .review-pending
if [[ $SITE_ONLY -eq 1 ]]; then
  echo "Site released; the league email is HELD. Check the live site in a minute or two, then: scripts/send-standings.sh"
else
  echo "Released. The site is deploying and the standings email goes to the league in a couple of minutes."
fi
