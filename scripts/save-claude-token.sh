#!/usr/bin/env bash
# Saves the token from `claude setup-token` where the recap writer looks for it.
# The paste is hidden (nothing echoes) and the file is readable by you only.
set -euo pipefail
DIR="$HOME/.config/church-league"
FILE="$DIR/claude-token"
mkdir -p "$DIR" && chmod 700 "$DIR"

echo
echo "Paste the token (it starts with sk-ant-) and press Enter."
echo "Nothing will show while you paste - that is on purpose."
printf '> '
IFS= read -rs TOKEN
echo
TOKEN="$(printf '%s' "$TOKEN" | tr -d '[:space:]')"

if [[ "$TOKEN" != sk-ant-* ]]; then
  echo "That doesn't start with sk-ant-, so nothing was saved. Copy the whole token and run this again."
  exit 1
fi
umask 077
printf '%s\n' "$TOKEN" > "$FILE"
chmod 600 "$FILE"
unset TOKEN
printf '' | pbcopy 2>/dev/null || true
echo "Saved. Clipboard cleared. You can close this tab."
