#!/usr/bin/env bash
# Open (or comment on) the one open « pipeline » issue: the owner is notified of failed and degraded daily runs.
# Usage: alert.sh "<title line>" [file whose content goes in the body]. Needs GH_TOKEN with issues: write.
set -euo pipefail
title="$1"
body=$(mktemp)
echo "$title — $GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" > "$body"
if [ -n "${2:-}" ] && [ -s "$2" ]; then
  # distinct lines only, capped under GitHub's 65,536-character comment limit
  { echo; echo '```'; sort -u "$2" | head -c 60000 || true; echo; echo '```'; } >> "$body"  # head closing early is fine
fi
gh label create pipeline --force --description "Daily pipeline failed or degraded" >/dev/null
open=$(gh issue list --label pipeline --state open --json number --jq '.[0].number // empty')
if [ -n "$open" ]; then
  gh issue comment "$open" --body-file "$body"
else
  gh issue create --label pipeline --title "Pipeline quotidien : $title" --body-file "$body"
fi
