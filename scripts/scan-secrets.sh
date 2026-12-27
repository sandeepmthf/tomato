#!/usr/bin/env bash
# Lightweight secret scanner for Tomato Live.
# Prefers gitleaks when installed; otherwise falls back to pattern scanning
# of tracked files. Exit code 1 = potential secret found.
set -uo pipefail

cd "$(dirname "$0")/.."

if command -v gitleaks >/dev/null 2>&1; then
  echo "[scan-secrets] running gitleaks (working tree + full history)..."
  gitleaks detect --source . --redact --no-banner --log-opts="--all" --exit-code 1
  status=$?
  if [ $status -eq 0 ]; then
    echo "[scan-secrets] PASS: no secrets detected (gitleaks)"
  else
    echo "[scan-secrets] FAIL: gitleaks reported findings (see redacted output above)"
  fi
  exit $status
fi

echo "[scan-secrets] gitleaks not installed; running pattern scan of tracked files"

# Files that intentionally contain placeholder/example values.
ALLOWLIST_REGEX='^(\.env\.example|tests/setupEnv\.ts|scripts/(smoke-test|simulate-payment)\.sh|docker-compose\.yml|README\.md|DEPLOYMENT\.md|docs/)'

PATTERNS=(
  'AKIA[0-9A-Z]{16}'
  'ghp_[A-Za-z0-9]{36}'
  'github_pat_[A-Za-z0-9_]{20,}'
  'sk_live_[A-Za-z0-9]{16,}'
  'rk_live_[A-Za-z0-9]{16,}'
  'xox[baprs]-[A-Za-z0-9-]{10,}'
  'AIza[0-9A-Za-z_-]{35}'
  '-----BEGIN [A-Z ]*PRIVATE KEY-----'
  'firebase-adminsdk-[A-Za-z0-9_-]+\.json'
)

failures=0
while IFS= read -r file; do
  [ -f "$file" ] || continue
  if echo "$file" | grep -qE "$ALLOWLIST_REGEX"; then
    continue
  fi
  for pattern in "${PATTERNS[@]}"; do
    if grep -qnE "$pattern" "$file" 2>/dev/null; then
      # Never print the matching content; only the file and rule.
      echo "[scan-secrets] FAIL: pattern '$pattern' matched in $file"
      failures=$((failures + 1))
    fi
  done
done < <(git ls-files)

# Also ensure no real env files are tracked.
if git ls-files | grep -qE '^\.env$|\.env\.(local|production|development)$'; then
  echo "[scan-secrets] FAIL: a real .env file is tracked by git"
  failures=$((failures + 1))
fi

if [ $failures -eq 0 ]; then
  echo "[scan-secrets] PASS: no secret patterns detected in tracked files"
else
  echo "[scan-secrets] FAIL: $failures finding(s)"
fi
exit $((failures > 0 ? 1 : 0))