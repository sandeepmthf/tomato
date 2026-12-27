#!/usr/bin/env bash
# End-to-end smoke test against a running Tomato Live server (default :3100).
set -euo pipefail
BASE="${BASE:-http://localhost:3100}"
SECRET="${WEBHOOK_SECRET:-whsec_aiopen_r2_test}"
RUN_ID="$(date +%s)-$$"

# DEV-ONLY: clean the target database so leftover riders/orders from previous
# runs cannot interfere with dispatch ranking. Set SKIP_CLEANUP=true to disable.
if [ "${SKIP_CLEANUP:-false}" != "true" ] && command -v psql >/dev/null 2>&1 && [ -f .env ]; then
  DB_URL=$(grep -E '^DATABASE_URL=' .env | head -1 | cut -d '=' -f 2-)
  DB_URL=${DB_URL%%\?*}  # strip Prisma-only query params (e.g. ?schema=public) which psql rejects
  if [ -n "$DB_URL" ]; then
    if psql "$DB_URL" -q -c "TRUNCATE TABLE outbox_events, order_status_history, idempotency_keys, webhook_events, rider_assignments, dispatch_offers, rider_locations, payments, order_items, orders, riders, restaurants, users RESTART IDENTITY CASCADE" >/dev/null 2>&1; then
      echo "dev database cleaned"
    else
      echo "warning: database cleanup failed (continuing)"
    fi
  fi
fi

j() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d$1)"; }

echo "== 1. eval actors =="
ACTORS=$(curl -s -X POST "$BASE/api/eval/actors" -H 'Content-Type: application/json' \
  -d '{"riders":2,"restaurants":1,"customers":2,"near":{"lat":28.6139,"lng":77.209},"rider_capacity":2}')
# The offer goes to whichever rider is NEAREST the restaurant, so keep all riders
RIDER_IDS=$(echo "$ACTORS" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.riders.map(r=>r.id).join(' '))")
RIDER_TOKENS=$(echo "$ACTORS" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.riders.map(r=>r.token).join(' '))")
REST_TOKEN=$(echo "$ACTORS" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.restaurants[0].token)")
REST_ID=$(echo "$ACTORS" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.restaurants[0].id)")
CUST_TOKEN=$(echo "$ACTORS" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.customers[0].token)")
echo "riders=$RIDER_IDS restaurant=$REST_ID"

echo "== 2. create order (idempotent) =="
ORDER=$(curl -s -X POST "$BASE/api/orders" -H "Authorization: Bearer $CUST_TOKEN" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: smoke-order-$RUN_ID" \
  -d "{\"restaurantId\":\"$REST_ID\",\"items\":[{\"name\":\"Pizza\",\"quantity\":1,\"unitPrice\":250}],\"deliveryAddress\":\"28.62,77.21\",\"deliveryLat\":28.62,\"deliveryLng\":77.21}")
ORDER_ID=$(echo "$ORDER" | j ".data.id")
TOTAL=$(echo "$ORDER" | j ".data.total")
echo "order=$ORDER_ID total=$TOTAL"

ORDER2=$(curl -s -X POST "$BASE/api/orders" -H "Authorization: Bearer $CUST_TOKEN" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: smoke-order-$RUN_ID" \
  -d "{\"restaurantId\":\"$REST_ID\",\"items\":[{\"name\":\"Pizza\",\"quantity\":1,\"unitPrice\":250}],\"deliveryAddress\":\"28.62,77.21\",\"deliveryLat\":28.62,\"deliveryLng\":77.21}")
REPLAY_ID=$(echo "$ORDER2" | j ".data.id")
[ "$REPLAY_ID" = "$ORDER_ID" ] && echo "idempotent replay OK" || { echo "IDEMPOTENCY FAIL"; exit 1; }

echo "== 3. payment webhook =="
EVENT="{\"id\":\"smoke-evt-$RUN_ID\",\"type\":\"payment.success\",\"data\":{\"orderId\":\"$ORDER_ID\",\"amount\":$TOTAL,\"currency\":\"INR\"}}"
RAW=$(printf '%s' "$EVENT")
TS=$(date +%s)
SIG=$(node -e "const c=require('crypto');console.log(c.createHmac('sha256','$SECRET').update('$TS.$RAW').digest('hex'))")
WEBHOOK=$(curl -s -X POST "$BASE/api/payments/webhook" -H 'Content-Type: application/json' -H "X-Signature: t=$TS,v1=$SIG" -d "$RAW")
echo "$WEBHOOK" | j ".data.processed" | grep -q true && echo "webhook processed OK" || { echo "WEBHOOK FAIL: $WEBHOOK"; exit 1; }

echo "== 3b. replay rejected =="
DUP=$(curl -s -X POST "$BASE/api/payments/webhook" -H 'Content-Type: application/json' -H "X-Signature: t=$TS,v1=$SIG" -d "$RAW")
echo "$DUP" | j ".data.duplicate" | grep -q true && echo "replay duplicate OK" || { echo "REPLAY FAIL: $DUP"; exit 1; }

echo "== 3c. bad signature rejected =="
BAD=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/api/payments/webhook" -H 'Content-Type: application/json' -H "X-Signature: t=$TS,v1=$(printf '0%.0s' {1..64})" -d "$RAW")
[ "$BAD" = "401" ] && echo "bad signature 401 OK" || { echo "BAD SIG FAIL: $BAD"; exit 1; }

echo "== 4. restaurant accepts + READY =="
curl -s -X POST "$BASE/api/orders/$ORDER_ID/status" -H "Authorization: Bearer $REST_TOKEN" -H 'Content-Type: application/json' -d '{"status":"ACCEPTED"}' | j ".data.status" | grep -q ACCEPTED && echo "accepted OK"
curl -s -X POST "$BASE/api/orders/$ORDER_ID/status" -H "Authorization: Bearer $REST_TOKEN" -H 'Content-Type: application/json' -d '{"status":"READY"}' | j ".data.status" | grep -q READY && echo "ready OK"

echo "== 5. illegal transition rejected =="
ILLEGAL=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/api/orders/$ORDER_ID/status" -H "Authorization: Bearer $REST_TOKEN" -H 'Content-Type: application/json' -d '{"status":"DELIVERED"}')
[ "$ILLEGAL" = "409" ] && echo "illegal transition 409 OK" || { echo "ILLEGAL FAIL: $ILLEGAL"; exit 1; }

echo "== 6. wait for async dispatch offer (poll all riders) =="
OFFER_ID=""
OFFER_RIDER=""
OFFER_TOKEN=""
RID_ARR=($RIDER_IDS)
TOK_ARR=($RIDER_TOKENS)
for attempt in $(seq 1 45); do
  for i in "${!RID_ARR[@]}"; do
    RID="${RID_ARR[$i]}"
    TOKEN="${TOK_ARR[$i]}"
    OFFERS=$(curl -s "$BASE/api/riders/$RID/offers" -H "Authorization: Bearer $TOKEN")
    FOUND=$(echo "$OFFERS" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));const o=(d.offers||[]).find(x=>x.order_id==='$ORDER_ID');console.log(o?o.offer_id:'')")
    if [ -n "$FOUND" ]; then
      OFFER_ID="$FOUND"; OFFER_RIDER="$RID"; OFFER_TOKEN="$TOKEN"
      break 2
    fi
  done
  sleep 1
done
[ -n "$OFFER_ID" ] && echo "offer created OK ($OFFER_ID for rider $OFFER_RIDER)" || { echo "DISPATCH FAIL"; exit 1; }

echo "== 7. rider accepts =="
ACCEPT=$(curl -s -X POST "$BASE/api/riders/$OFFER_RIDER/offers/$OFFER_ID/accept" -H "Authorization: Bearer $OFFER_TOKEN")
echo "$ACCEPT" | j ".data.accepted" | grep -q true && echo "accept OK" || { echo "ACCEPT FAIL: $ACCEPT"; exit 1; }

echo "== 8. pickup + deliver =="
curl -s -X POST "$BASE/api/orders/$ORDER_ID/status" -H "Authorization: Bearer $OFFER_TOKEN" -H 'Content-Type: application/json' -d '{"status":"PICKED_UP"}' | j ".data.status" | grep -q PICKED_UP && echo "picked up OK"
curl -s -X POST "$BASE/api/orders/$ORDER_ID/status" -H "Authorization: Bearer $OFFER_TOKEN" -H 'Content-Type: application/json' -d '{"status":"DELIVERED"}' | j ".data.status" | grep -q DELIVERED && echo "delivered OK"

echo "== 9. support ask =="
SUP=$(curl -s -X POST "$BASE/api/support/ask" -H "Authorization: Bearer $CUST_TOKEN" -H 'Content-Type: application/json' \
  -d "{\"question\":\"Where is my order?\",\"orderId\":\"$ORDER_ID\"}")
echo "$SUP" | j ".data.data.orderStatus" | grep -q DELIVERED && echo "support grounded OK" || { echo "SUPPORT FAIL: $SUP"; exit 1; }
echo "$SUP" | j ".data.provider"

echo "== 10. unknown offer returns 404 =="
NOTFOUND=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/api/riders/$OFFER_RIDER/offers/00000000-0000-4000-8000-000000000000/accept" -H "Authorization: Bearer $OFFER_TOKEN")
[ "$NOTFOUND" = "404" ] && echo "unknown offer 404 OK" || { echo "404 FAIL: $NOTFOUND"; exit 1; }

echo
echo "SMOKE TEST: ALL PASS"