#!/usr/bin/env bash
# Dev/demo helper: pay for an order through the REAL webhook contract.
#
# This script signs a payment.success event with the server-side WEBHOOK_SECRET
# (read from .env or the environment) and POSTs it to /api/payments/webhook.
# It exercises the exact production verification path — there is no bypass.
#
# Usage:
#   bash scripts/simulate-payment.sh <orderId> [amount]
#
# The amount defaults to the order total fetched from the API when a token is
# provided via SIM_CUSTOMER_TOKEN; otherwise you must pass the amount.
set -euo pipefail

ORDER_ID="${1:?usage: simulate-payment.sh <orderId> [amount]}"
AMOUNT="${2:-}"
BASE="${API_BASE:-http://localhost:3000}"

# Load WEBHOOK_SECRET from environment or .env (never committed).
if [ -z "${WEBHOOK_SECRET:-}" ] && [ -f .env ]; then
  WEBHOOK_SECRET=$(grep -E '^WEBHOOK_SECRET=' .env | head -1 | cut -d '=' -f 2-)
fi
: "${WEBHOOK_SECRET:?WEBHOOK_SECRET not set (env or .env)}"

if [ -z "$AMOUNT" ]; then
  if [ -n "${SIM_CUSTOMER_TOKEN:-}" ]; then
    AMOUNT=$(curl -s "$BASE/api/orders/$ORDER_ID" -H "Authorization: Bearer $SIM_CUSTOMER_TOKEN" \
      | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.data?.total ?? '')")
  fi
  : "${AMOUNT:?pass the order total as the second argument (or set SIM_CUSTOMER_TOKEN)}"
fi

EVENT="{\"id\":\"sim-evt-$(date +%s)-$$\",\"type\":\"payment.success\",\"data\":{\"orderId\":\"$ORDER_ID\",\"amount\":$AMOUNT,\"currency\":\"INR\"}}"
RAW=$(printf '%s' "$EVENT")
TS=$(date +%s)
SIG=$(node -e "const c=require('crypto');console.log(c.createHmac('sha256',process.argv[1]).update(process.argv[2]).digest('hex'))" "$WEBHOOK_SECRET" "$TS.$RAW")

echo "Posting signed payment.success for order $ORDER_ID (amount $AMOUNT)..."
curl -s -X POST "$BASE/api/payments/webhook" \
  -H 'Content-Type: application/json' \
  -H "X-Signature: t=$TS,v1=$SIG" \
  -d "$RAW"
echo