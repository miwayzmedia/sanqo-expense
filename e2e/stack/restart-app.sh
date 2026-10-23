#!/usr/bin/env bash
# Language: Bash — rebuild and restart the Next.js app against the local e2e stack
set -euo pipefail
cd "$(dirname "$0")/../.."
[ -f e2e/.state/next.pid ] && kill "$(cat e2e/.state/next.pid)" 2>/dev/null || true
# bracketed pattern so pkill never matches this script's own command line
pkill -f "next-serve[r]" 2>/dev/null || true
sleep 1
set -a; source e2e/.state/env; set +a
export ANTHROPIC_API_KEY=test-key ANTHROPIC_BASE_URL=http://127.0.0.1:54340 AI_MODEL=claude-sonnet-5-5 NEXT_TELEMETRY_DISABLED=1 \
  EMAIL_PROVIDER=smtp SMTP_URL=smtp://127.0.0.1:2500 CRON_SECRET=local-e2e-cron-secret-0123456789
npx next build > e2e/.state/build.log 2>&1
setsid nohup npx next start -p 3000 > e2e/.state/next.log 2>&1 < /dev/null &
echo $! > e2e/.state/next.pid
for i in $(seq 1 30); do curl -sf -o /dev/null http://localhost:3000/login && break; sleep 1; done
echo "app restarted"
