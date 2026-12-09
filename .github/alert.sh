#!/usr/bin/env bash
# Open (or comment on) the one open « pipeline » issue: the owner is notified of failed and degraded daily runs.
# Usage: alert.sh "<title line>" [file whose content goes in the body]. Needs GH_TOKEN with issues: write.
set -euo pipefail
title="$1"
body="$title — $GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
if [ -n "${2:-}" ] && [ -s "$2" ]; then body="$body"$'\n\n```\n'"$(cat "$2")"$'\n```'; fi
gh label create pipeline --force --description "Daily pipeline failed or degraded" >/dev/null
open=$(gh issue list --label pipeline --state open --json number --jq '.[0].number // empty')
if [ -n "$open" ]; then
  gh issue comment "$open" --body "$body"
else
  gh issue create --label pipeline --title "Pipeline quotidien : $title" --body "$body"
fi
