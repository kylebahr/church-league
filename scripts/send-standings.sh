#!/usr/bin/env bash
# Sends the standings email to the LEAGUE for the latest week on main. Used
# after `scripts/release-week.sh --site-only`, once the live site has been
# checked. --once (applied by the workflow) means it can never send the same
# week twice, so running this again is harmless.
set -euo pipefail
cd "$(dirname "$0")/.."
GH="${CL_GH:-$(command -v gh || echo /usr/local/bin/gh)}"
git fetch -q origin main
WEEK="$(git ls-tree --name-only origin/main data/weeks/ | sed -n 's/.*-w\([0-9]*\)\.csv$/\1/p' | sort -n | tail -1)"
echo "Sending the Week $((10#$WEEK)) standings email to the league..."
"$GH" workflow run emails.yml --ref main -f kind=standings -f dry=false -f slot=manual
echo "Requested. It goes out in about a minute."
