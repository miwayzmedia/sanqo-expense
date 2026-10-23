#!/usr/bin/env bash
# Language: Bash — stop the local e2e stack
STATE="$(dirname "$0")/../.state"
[ -f "$STATE/pids" ] && xargs -r kill < "$STATE/pids" 2>/dev/null
rm -f "$STATE/pids"
