#!/usr/bin/env bash
# Installs (or removes) the launchd agent that fires the lineup reminders from
# this Mac at the real times. See scripts/fire-reminder.sh for why.
#
#   ./scripts/install-reminders.sh              # install and start
#   ./scripts/install-reminders.sh --status
#   ./scripts/install-reminders.sh --uninstall
#
# Times are Central, wall clock (launchd follows the Mac's time zone, so DST
# needs no handling): Wed 4:30pm, Thu 8:30am, Thu 3:30pm, Sat 8:30am.
# If the Mac is asleep, launchd runs the missed one on wake; a reminder that
# would land after lock is refused by email.mjs.

set -euo pipefail
LABEL="com.kylebahr.churchleague.reminders"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/church-league.log"
is_loaded() { local n; n="$(launchctl list 2>/dev/null | grep -c "$LABEL" || true)"; [[ "${n:-0}" -gt 0 ]]; }

case "${1:-install}" in
  --status)
    is_loaded && echo "loaded: yes" || echo "loaded: no"
    echo "plist:  $PLIST $([[ -f $PLIST ]] && echo '(present)' || echo '(missing)')"
    grep ' reminder: ' "$LOG" 2>/dev/null | tail -5 | sed 's/^/  /' || true
    exit 0 ;;
  --uninstall)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || launchctl unload "$PLIST" 2>/dev/null || true
    rm -f "$PLIST"; echo "Reminder agent removed. GitHub's cron still tries on its own."; exit 0 ;;
esac

GH_BIN="$(command -v gh || true)"
[[ -n "$GH_BIN" ]] || { echo "gh is not on your PATH." >&2; exit 1; }
"$GH_BIN" auth status >/dev/null 2>&1 || { echo "gh is not logged in (gh auth login)." >&2; exit 1; }
mkdir -p "$HOME/Library/LaunchAgents" "$(dirname "$LOG")"

slot() { printf '    <dict><key>Weekday</key><integer>%s</integer><key>Hour</key><integer>%s</integer><key>Minute</key><integer>%s</integer></dict>\n' "$1" "$2" "$3"; }
cat > "$PLIST" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$REPO/scripts/fire-reminder.sh</string></array>
  <key>StartCalendarInterval</key>
  <array>
$(slot 3 16 30)$(slot 4 8 30)$(slot 4 15 30)$(slot 6 8 30)
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>CL_GH</key><string>$GH_BIN</string></dict>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
  <key>RunAtLoad</key><false/>
</dict>
</plist>
PLIST_EOF
plutil -lint "$PLIST" >/dev/null || { echo "generated plist is malformed" >&2; exit 1; }
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || launchctl load "$PLIST" 2>/dev/null || true
is_loaded || { echo "FAILED: agent did not register. plist: $PLIST" >&2; exit 1; }
echo "Reminder agent installed: Wed 4:30pm, Thu 8:30am, Thu 3:30pm, Sat 8:30am (Central)."
echo "Test the plumbing without sending:  scripts/fire-reminder.sh --test"
