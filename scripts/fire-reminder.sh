#!/usr/bin/env bash
# Asks GitHub to send the lineup reminder NOW, from this Mac, on time.
#
# Why this exists: GitHub's own cron is best-effort, and in December 2026 it
# ran 12-14 hours late on this repo. Week 14's only reminder went out at
# 3:53am Thursday and both Thursday reminders for Weeks 13 and 14 fired after
# lock (correctly refused). A workflow_dispatch, unlike a cron tick, starts
# within seconds - so launchd on this Mac fires at the real times and GitHub's
# cron stays in emails.yml as the backstop. --once is keyed by slot, so the
# two cannot double-send, and email.mjs still refuses anything past lock.
#
#   scripts/fire-reminder.sh          # pick the slot from the clock and send
#   scripts/fire-reminder.sh --test   # same dispatch with dry=true: proves the plumbing, sends nothing
#
# Installed by scripts/install-reminders.sh. Log: ~/Library/Logs/church-league.log

set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
LOG="$HOME/Library/Logs/church-league.log"
GH="${CL_GH:-$(command -v gh || echo /usr/local/bin/gh)}"
log() { printf '%s  reminder: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >> "$LOG"; }

DRY=false; [[ "${1:-}" == "--test" ]] && DRY=true

# launchd fires late after sleep, so the slot comes from the clock at run time.
DOW=$(TZ=America/Chicago date +%u)   # 1=Mon .. 7=Sun
HOUR=$(TZ=America/Chicago date +%H)
case "$DOW" in
  3) SLOT=wed-pm ;;
  4) if (( 10#$HOUR < 12 )); then SLOT=thu-am; else SLOT=thu-pm; fi ;;
  5|6) SLOT=sat-am ;;                # only weeks with a weekend lock send anything
  *) SLOT=manual ;;
esac
[[ $DRY == true ]] && SLOT=manual

cd "$REPO" || exit 0
if out="$("$GH" workflow run emails.yml --ref main -f kind=reminder -f slot="$SLOT" -f dry="$DRY" 2>&1)"; then
  log "dispatched slot=$SLOT dry=$DRY"
else
  log "dispatch FAILED slot=$SLOT: $out"
  osascript -e "display notification \"Reminder dispatch failed - see church-league.log\" with title \"Church League\"" >/dev/null 2>&1 || true
  exit 1
fi
