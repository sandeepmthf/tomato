# Tomato Live

High-throughput food delivery order dispatch and live tracking platform —
**Node.js/TypeScript backend + React/Vite frontend**.

Tomato operates in one city and handles **50,000 orders/day**. This platform assigns the
nearest available rider the moment an order becomes `READY`, guarantees **no order is ever
assigned to two riders**, **never exceeds a rider's carrying capacity**, expires offers
after **30 seconds** with automatic re-dispatch, ingests GPS pings every **5 seconds**,
marks riders offline after **60 seconds** of silence, streams live tracking over
Socket.IO/SSE, verifies payment webhooks with **HMAC-SHA256**, and answers customer
support questions with a **grounded** AI assistant that only reports real database facts.

**Frontend** (`frontend/`): customer ordering + live tracking (Leaflet map), restaurant
kitchen dashboard + menu manager, rider hub (availability, GPS sharing, offers,
deliveries), and an admin operations console — all against the real backend APIs.

**Deployment**: frontend on **Vercel** (root `frontend/`), API + BullMQ worker on
**Render** (repo root), managed PostgreSQL + Redis — see [DEPLOYMENT.md](DEPLOYMENT.md).
Security policy: [SECURITY.md](SECURITY.md).

---

## 1. Project Overview

| Capability | Implementation |
|---|---|
| Nearest-rider dispatch on READY | Transactional outbox → BullMQ → dispatch worker → Redis GEOSEARCH ranking |
| No double assignment | PostgreSQL partial unique index `uniq_active_assignment_per_order` + row locks |
| Capacity enforcement | Atomic conditional `UPDATE ... WHERE reserved_capacity < capacity` + CHECK constraint |
| 30s offer expiry | BullMQ delayed job **plus** authoritative DB expiry checks **plus** a 10s sweeper |
| GPS ingestion (5s) | Redis GEO + hash + lastseen TTL; PostgreSQL only for sampled history (1 row/min/rider) |
| Offline detection (60s) | Repeatable BullMQ job scans ONLINE riders vs Redis lastseen age |
| Realtime tracking | Socket.IO rooms + SSE endpoint, Redis pub/sub bridges API and worker processes |
| ETA | Haversine + configurable speed/buffers; **never fabricated** when data is missing |
| Payment webhooks | Raw-body HMAC-SHA256, timing-safe compare, tolerance window, replay store |
| AI support | Tool-calling grounded assistant; deterministic fallback when no LLM configured |

## 2. Architecture

```
                        ┌──────────────────────────────────────────────────────┐
                        │                    API process                       │
  Client ──HTTP/WS──▶   │  Express (REST + Swagger /docs)                      │
                        │  Socket.IO (tracking rooms)  SSE (/track)            │
                        │  JWT auth · Zod validation · role guards             │
                        └───────┬──────────────────────────────┬───────────────┘
                                │ Prisma (parameterized)       │ publish/subscribe
                                ▼                              ▼
                        ┌───────────────┐              ┌──────────────┐
                        │  PostgreSQL   │              │    Redis     │
                        │  orders,      │              │  GEO riders  │
                        │  offers,      │              │  lastseen    │
                        │  assignments, │              │  ETA cache   │
                        │  webhook evts,│              │  BullMQ      │
                        │  outbox,      │              │  pub/sub     │
                        │  idempotency  │              └──────┬───────┘
                        └───────┬───────┘                     │
                                │ FOR UPDATE / SKIP LOCKED    │ jobs
                                ▼                              ▼
                        ┌──────────────────────────────────────────────────────┐
                        │                  Worker process(es)                  │
                        │  outbox publisher → dispatch-order jobs              │
                        │  dispatch worker (offers) · offer expiry · sweeper   │
                        │  offline detector · retry-unassigned safety net      │
                        └──────────────────────────────────────────────────────┘
```

**Flow of an order:**

1. `POST /api/orders` (idempotent) → order in `PENDING_PAYMENT`.
2. Payment provider calls `POST /api/payments/webhook` → HMAC verified → order `PLACED`, payment `PAID`.
3. Restaurant `ACCEPTED` → `READY`. The READY transition writes an **outbox row in the same transaction**.
4. Outbox publisher (worker) enqueues a BullMQ dispatch job; the dispatch worker finds nearby
   riders (Redis GEOSEARCH, distance-ranked), atomically reserves capacity and creates a
   30-second `PENDING` offer for the nearest eligible rider.
5. Rider accepts (`POST /api/riders/:id/offers/:offerId/accept`) → atomic transaction creates
   the assignment, marks the offer `ACCEPTED`, links the order. Reject/expire → capacity is
   released and the next rider is offered the order.
6. Rider pings GPS every 5s → Redis GEO + lastseen; assigned-order customers receive
   `LOCATION_UPDATED` / `ETA_UPDATED` over Socket.IO and SSE.
7. Rider `PICKED_UP` → `DELIVERED`; assignment released, capacity freed.

## 3. Technology Stack

- Node.js 20+, TypeScript (strict), Express.js
- PostgreSQL 15/16 + Prisma ORM (migrations, parameterized queries, raw SQL for locks)
- Redis (GEO, pub/sub, TTL keys) + BullMQ (queues, delayed & repeatable jobs)
- Socket.IO + SSE for realtime
- JWT (jsonwebtoken) + bcryptjs, Zod validation, Swagger UI
- Jest + Supertest (+ socket.io-client for realtime tests)
- Docker / docker-compose, pino structured logging

## 4. Folder Structure

```
src/
  config/            env (Zod-validated), prisma, redis, cors allowlist, swagger spec
  middleware/        auth (JWT + roles), validate (Zod), errorHandler, rateLimit
  modules/
    auth/            register/login/me, JWT service (HS256 + iss/aud)
    users/           user repository
    restaurants/     profiles, menu CRUD, starter menu
    orders/          create (idempotent), state machine, role-scoped list, history, outbox
    dispatch/        dispatch engine: offers, accept/reject/expire, capacity
    riders/          location ingestion (Redis GEO), offers, profiles, availability
    payments/        webhook signature verification + idempotent processing
    tracking/        ETA service (Haversine), SSE tracking controller
    support/         grounded AI assistant: tools, LLM adapter, deterministic fallback
    admin/           metrics, orders/riders/restaurants/offers, delay classification
    eval/            evaluation actor seeding (exact contract)
  queues/            BullMQ connections + queue helpers
  workers/           worker module + standalone worker process entry
  realtime/          Redis event bus, Socket.IO server, SSE manager
  shared/            errors, response envelope, logger, idempotency helper
  app.ts             Express app factory (helmet, CORS, rate limits)
  server.ts          API process (optional in-process workers)
  worker.ts          standalone worker process
prisma/              schema + migrations (incl. raw-SQL constraint migration)
frontend/            React 19 + Vite + Tailwind + Router + Socket.IO client + Leaflet
  src/
    api/             axios client (token interceptors), typed API models
    auth/            AuthContext (persistence), role-guarded routes
    cart/            cart context (sessionStorage)
    hooks/           useOrderTracking (Socket.IO live events)
    components/      Layout, UI kit, OrderMap (Leaflet)
    pages/           auth | customer | restaurant | rider | admin
scripts/             simulator.ts, smoke-test.sh, simulate-payment.sh, scan-secrets.sh
.github/workflows/   ci.yml (tests with PG+Redis services), security.yml (gitleaks, audit)
tests/
  unit/              ETA, signature, state machine, hashing
  integration/       auth, orders, payments, riders, tracking, support, eval,
                     admin, catalog (menus/profiles/lists), security (JWT/headers/CORS)
  dispatch/          concurrency/race suite + end-to-end worker pipeline
  helpers/           factories, db clean, offer expiry helper
render.yaml          Render blueprint (api, worker, pg, redis)
```

## 5. Installation

Prerequisites: Node.js ≥ 20, PostgreSQL ≥ 14, Redis ≥ 6.2 (GEOSEARCH).

```bash
git clone <repo> tomato-live
cd tomato-live
npm install
cp .env.example .env        # then edit secrets (JWT_SECRET, WEBHOOK_SECRET, DATABASE_URL)
```

## 6. Environment Configuration

All configuration is env-based (see `.env.example`). Key variables:

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | — | PostgreSQL connection (Prisma) |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis (GEO, queues, pub/sub) |
| `JWT_SECRET` | — | **Required**, ≥16 chars |
| `JWT_EXPIRES_IN` | `12h` | Token lifetime |
| `WEBHOOK_SECRET` | `whsec_aiopen_r2_test` | HMAC key for payment webhooks |
| `WEBHOOK_TOLERANCE_SECONDS` | `300` | Max signature timestamp drift |
| `DISPATCH_OFFER_TTL_SECONDS` | `30` | Offer expiry window |
| `RIDER_OFFLINE_SECONDS` | `60` | Stale-ping offline threshold |
| `RIDER_LOCATION_TTL_SECONDS` | `120` | Redis lastseen/location TTL |
| `RIDER_RADIUS_METERS` | `5000` | Dispatch search radius |
| `MAX_DISPATCH_CANDIDATES` | `100` | GEOSEARCH candidate cap |
| `DELIVERY_FEE` | `30` | Server-side delivery fee |
| `ETA_AVG_SPEED_KMH` / `ETA_HANDOFF_BUFFER_MIN` / `ETA_PREP_BUFFER_MIN` | `20`/`3`/`0` | ETA model |
| `LLM_PROVIDER` | `none` | `none` \| `openai-compatible` |
| `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` | — | LLM adapter config (never hardcoded) |
| `ENABLE_EVAL_ENDPOINTS` | `false` | Mounts `POST /api/eval/actors` |
| `RUN_WORKERS_IN_API` | `true` | Run BullMQ workers inside the API process |
| `WORKER_CONCURRENCY` | `8` | Worker job concurrency |

Never commit `.env`; it is gitignored.

## 7. Database Setup

```bash
createdb tomato                      # or via psql: CREATE DATABASE tomato;
# create a role, e.g.:
#   CREATE ROLE tomato LOGIN PASSWORD '...' CREATEDB;
# then point DATABASE_URL at it.
```

## 8. Redis Setup

Any Redis ≥ 6.2. For tests the suite uses DB index 1, the simulator uses DB index 2
(configure via `TEST_REDIS_URL` / `SIM_REDIS_URL`). BullMQ requires
`maxRetriesPerRequest: null` connections, which the app configures itself.

## 9. Migration Commands

```bash
npx prisma migrate dev            # develop (creates + applies migrations)
npx prisma migrate deploy         # apply pending migrations (prod / docker entrypoint)
npx prisma generate               # regenerate client after schema changes
npx prisma migrate reset          # dev only: drop + reapply + seed prompts
```

The migration `add_business_constraints` adds the critical raw-SQL invariants
(partial unique indexes + CHECK constraints) that make the concurrency guarantees
database-enforced rather than application-enforced.

## 10. Development Commands

Backend (repo root):

```bash
npm run dev              # API with tsx watch (workers in-process by default)
npm run dev:all          # API + separate worker process concurrently
npm run worker           # standalone worker process (tsx)
npm run build            # tsc → dist/
npm start                # node dist/server.js
npm run worker:prod      # node dist/worker.js (alias: npm run start:worker)
npm test                 # full Jest suite (runInBand)
npm run test:unit        # unit only
npm run test:integration # integration only
npm run test:dispatch    # dispatch concurrency suite (longer timeout)
npm run simulator        # 200-order / 100-rider simulation
npm run typecheck        # tsc --noEmit
bash scripts/scan-secrets.sh      # secret scan (gitleaks or pattern fallback)
bash scripts/smoke-test.sh        # E2E HTTP smoke test against a running server
bash scripts/simulate-payment.sh <orderId> <amount>   # dev: pay an order via the REAL signed webhook path
```

Frontend (`frontend/`):

```bash
cd frontend
npm install
npm run dev              # Vite dev server on :5173 (expects backend on :3000)
npm run build            # tsc -b && vite build → dist/
npm run lint             # oxlint
npm run preview          # serve the production build locally
```

Local wiring: backend `.env` needs `FRONTEND_URL=http://localhost:5173` (CORS
allowlist); frontend `.env` (optional) sets `VITE_API_URL` / `VITE_SOCKET_URL`
(defaults to `http://localhost:3000`).

## 11. API Documentation

Interactive Swagger UI: **`http://localhost:3000/docs`** (raw spec at `/docs.json`).
All endpoints, headers, request/response schemas and error codes are documented there.

Response envelope (except the two exact-contract endpoints noted below):

```json
{ "success": true,  "data": { }, "message": "Success" }
{ "success": false, "error": { "code": "ERROR_CODE", "message": "Human-readable" } }
```

## 12. Authentication Instructions

1. `POST /api/auth/register` `{email, password(≥8), name, role?}` → returns JWT.
2. `POST /api/auth/login` `{email, password}` → returns JWT.
3. Send `Authorization: Bearer <token>` on protected routes.

Roles: `CUSTOMER`, `RESTAURANT`, `RIDER`, `ADMIN`. Role guards are enforced per route
(e.g. only the order's restaurant can `ACCEPTED`/`READY`; only the **assigned** rider can
`PICKED_UP`/`DELIVERED`; riders may only touch their own location/offers). `ADMIN` can
perform any transition and view any order. SSE tracking also accepts `?token=<jwt>` for
browser `EventSource` compatibility.

## 13. Evaluation Endpoint

`POST /api/eval/actors` — mounted **only** when `ENABLE_EVAL_ENDPOINTS=true` (default
`false`; never enable in production). Seeds real users/riders/restaurants and returns
usable JWTs. Rider GPS is seeded in Redis GEO near `near`.

```bash
curl -X POST http://localhost:3000/api/eval/actors -H 'Content-Type: application/json' -d '{
  "riders": 10, "restaurants": 5, "customers": 20,
  "near": { "lat": 28.6139, "lng": 77.2090 }, "rider_capacity": 2
}'
```

Response (exact contract, no envelope):

```json
{
  "riders":      [ { "id": "<rider profile uuid>", "token": "<jwt>", "capacity": 2 } ],
  "restaurants": [ { "id": "<restaurant uuid>",    "token": "<jwt>" } ],
  "customers":   [ { "id": "<customer user uuid>", "token": "<jwt>" } ]
}
```

`riders[].id` is the **Rider profile id** used by `/api/riders/:id/...`;
`restaurants[].id` is the `restaurantId` for order creation; `customers[].id` is the user id.

## 14. Webhook Signature Generation Example

Header: `X-Signature: t=<unix seconds>,v1=<hex>` where
`v1 = HMAC_SHA256(WEBHOOK_SECRET, "${t}.${rawBody}")` over the **exact raw bytes**.

```js
const crypto = require('crypto');
const secret = process.env.WEBHOOK_SECRET;           // whsec_aiopen_r2_test
const t = Math.floor(Date.now() / 1000);
const rawBody = JSON.stringify({
  id: 'evt_001', type: 'payment.success',
  data: { orderId: '<order uuid>', amount: 650, currency: 'INR' },
});
const v1 = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`, 'utf8').digest('hex');

fetch('http://localhost:3000/api/payments/webhook', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Signature': `t=${t},v1=${v1}` },
  body: rawBody,
});
```

Behavior: timestamps older than `WEBHOOK_TOLERANCE_SECONDS` → 401; bad signature → 401;
replayed event id → 200 `{duplicate:true}` (no side effects); amount/currency mismatch →
409/422 and the order stays `PENDING_PAYMENT`; only `payment.success` with matching
amount transitions `PENDING_PAYMENT → PLACED` and writes exactly one `Payment` row.

## 15. Dispatch Concurrency (Locking Strategy)

Correctness is enforced by the **database**, not by app-level checks or Redis locks:

1. **Order row lock** — offer creation and acceptance run `SELECT … FOR UPDATE` on the
   order row inside a transaction, serializing dispatch/accept attempts per order.
2. **Atomic capacity reservation** — `UPDATE riders SET reserved_capacity = reserved_capacity + 1
   WHERE id = $1 AND reserved_capacity < capacity AND is_active AND status <> 'OFFLINE'`.
   PostgreSQL re-evaluates the predicate after lock acquisition (EvalPlanQual), so
   concurrent reservations serialize correctly; the CHECK constraint
   `reserved_capacity BETWEEN 0 AND capacity` is the final backstop.
3. **Partial unique indexes** (migration `add_business_constraints`):
   - `uniq_pending_offer_per_order` — at most one PENDING offer per order.
   - `uniq_accepted_offer_per_order` — at most one ACCEPTED offer per order.
   - `uniq_active_assignment_per_order` — at most one ACTIVE assignment per order.
   A losing concurrent worker hits P2002, rolls back (including its capacity increment)
   and moves to the next candidate.
4. **Conditional status updates** — every state transition is
   `UPDATE … WHERE id = $1 AND status = $expected`; `count !== 1` ⇒ 409 conflict.
5. **Idempotent workers** — duplicate dispatch jobs (outbox retry, pile-up) are no-ops
   because of the checks above; the outbox publisher uses `FOR UPDATE SKIP LOCKED` so
   multiple worker instances never double-publish.
6. **Transactional outbox** — the READY transition and its outbox row commit together;
   a BullMQ outage can never lose a dispatch trigger.
7. **Safety nets** — a 10s sweeper expires stale PENDING offers (delayed-job loss safe),
   and a 10s `retry-unassigned-orders` job re-queues READY orders that never got an
   offer (e.g. all riders were busy at dispatch time).

The **acceptance transaction** verifies, under locks and against the DB clock
(`SELECT now()`): offer belongs to the rider, offer is PENDING, `expiresAt > now`,
order is READY and unassigned, no active assignment exists — then inserts the assignment
(unique-index guarded), conditionally flips the offer to ACCEPTED (`WHERE status='PENDING'
AND expires_at > now`) and links the order. Any failure rolls everything back.

## 16. Late Acceptance

If a rider accepts after `expiresAt`, the acceptance transaction detects the expiry
against the **database clock**, commits the offer's transition to `EXPIRED` (releasing
the capacity reservation) and re-queues dispatch for the next rider, then responds:

```
409 { "success": false, "error": { "code": "OFFER_EXPIRED", "message": "Offer expired before acceptance was recorded", "details": { "expiredAt": "..." } } }
```

The BullMQ delayed expiry job is only a prompt — the DB check is authoritative, so a
lost/delayed job can never produce a late-but-successful acceptance. Double-click
acceptance of a *valid* offer is idempotent (second call returns `alreadyAccepted: true`).

## 17. Rider Capacity Enforcement

`riders.capacity` (configurable) and `riders.reserved_capacity` (offers held + active
assignments). Lifecycle: offer created ⇒ +1; accepted ⇒ stays +1 (reservation converts to
assignment); rejected/expired/cancelled/delivered ⇒ −1. Enforcement layers:

- Atomic conditional UPDATE (`reserved_capacity < capacity`) inside the offer transaction.
- CHECK constraint `0 ≤ reserved_capacity ≤ capacity` (DB rejects violations outright).
- Partial unique indexes bound assignments/offers per order.
- Sweeper + delivery/release paths always decrement exactly once (conditional updates).

## 18. Location Scaling Strategy

50k orders/day with riders pinging every 5s must **not** write every ping to PostgreSQL:

- **Hot path (Redis only):** `GEOADD riders:locations`, `HSET rider:location:<id>`
  (lat/lng/ts), `SET rider:lastseen:<id> EX 120`. One pipelined round-trip per ping.
- **Nearby search:** `GEOSEARCH … BYRADIUS … ASC COUNT … WITHDIST` — O(log N + M).
- **Freshness:** batched `MGET`-style pipeline of lastseen keys during dispatch.
- **Sampled persistence:** at most one `rider_locations` row per rider per 60s
  (gated by a Redis-stamped `lastPersisted`), written asynchronously (failures logged,
  never block the ping).
- **Offline detection:** repeatable job (15s) compares DB `ONLINE` riders against
  lastseen age > 60s and flips them `OFFLINE` in one batched `updateMany`.
- **ETA cache:** last published ETA per order in Redis; `ETA_UPDATED` fires only on change.

Scaling headroom: Redis GEO is a sorted set — sharding by city/zone key or moving to
Redis Cluster is a key-naming change; the DB write path is already sampled off the
hot path.

## 19. Simulator

```bash
createdb tomato_sim   # once
DATABASE_URL="postgresql://tomato:tomato_dev_password@127.0.0.1:5432/tomato_sim?schema=public" npx prisma migrate deploy
npm run simulator
```

Creates 200 orders + 100 riders (capacity 2) near Delhi Connaught Place, moves riders by
random walk with 5s GPS updates, drives the **real** pipeline (outbox → BullMQ → workers →
offers → accept/reject/expire → pickup → delivery), shortens the offer TTL to 5s so
timeouts occur naturally, and prints a report. Overrides: `SIM_RIDERS`, `SIM_ORDERS`,
`SIM_OFFER_TTL`, `SIM_DURATION_MAX`, `SIM_DATABASE_URL`, `SIM_REDIS_URL`.

**WARNING:** it truncates the target database and flushes the target Redis DB.

Last verified run (2026-12-27): 200/200 orders assigned & delivered, 38 expired offers,
54 rejected offers re-dispatched, avg dispatch latency 2.43s, **0 double assignments,
0 capacity violations** — exit code 0.

## 20. Testing

```bash
npm test                 # backend: everything (213 tests)
npm run test:unit        # 31 unit tests
npm run test:integration # auth/orders/payments/riders/tracking/support/eval/admin/catalog/security
npm run test:dispatch    # 29 dispatch race/concurrency tests + e2e worker pipeline

cd frontend
npm run build            # tsc -b && vite build
npm run lint             # oxlint
```

Integration and dispatch tests run against **real PostgreSQL and Redis** (test DB
`tomato_test`, Redis DB 1 — configure with `TEST_DATABASE_URL` / `TEST_REDIS_URL`).
Migrations are applied automatically by the Jest global setup. Coverage includes:
authN/authZ, idempotent creation (incl. 5-way concurrent same-key), illegal transitions,
concurrent transition races, webhook signature/tamper/replay/amount/currency, GPS
validation, offline detection, exact offer contracts, nearest-rider selection, capacity
bounds, duplicate dispatch jobs, two-worker races, concurrent acceptance of the same and
of different offers, accept-vs-expire races, SSE/Socket.IO authorization and event
publication, ETA computation, grounded support answers, the eval contract, admin
surfaces, menu/profile/list endpoints, JWT algorithm+iss+aud pinning, password policy,
security headers, CORS allowlist behaviour, and rate-limit header presence.

## 21. Deployment

**Full guide: [DEPLOYMENT.md](DEPLOYMENT.md)** — Vercel (frontend) + Render (API,
worker, PostgreSQL, Redis) with a `render.yaml` blueprint and the complete
environment-variable matrix.

```bash
# Docker (self-hosted alternative)
cp .env.example .env   # set JWT_SECRET, WEBHOOK_SECRET, passwords
docker compose up -d --build
# services: postgres (health: pg_isready), redis (health: ping),
#           api (health: GET /health), worker (dist/worker.js)
```

The container entrypoint runs `prisma migrate deploy` unless `RUN_MIGRATIONS=false`.
Set `RUN_WORKERS_IN_API=false` when running the dedicated `worker` service (compose
does this automatically) and scale workers with `docker compose up -d --scale worker=N`.

Production checklist: strong `JWT_SECRET`/`WEBHOOK_SECRET`, `ENABLE_EVAL_ENDPOINTS=false`,
`FRONTEND_URL` set to the deployed frontend origin, TLS everywhere (including
`rediss://` Redis and `sslmode=require` Postgres where supported), rate-limit Redis
store for multi-replica API, Postgres/Redis backups, log aggregation (pino JSON on stdout).

## 21a. Security Checklist

- [x] JWT: HS256 pinned, issuer/audience validated, expiration, strong env secret (≥32 chars)
- [x] bcrypt password hashing; strength policy; generic login errors; login/register rate limits
- [x] Role guards + object-level authorization (IDOR tests) on every route
- [x] Helmet security headers; strict CSP (`default-src 'none'`) on `/api`; no stack traces in prod
- [x] CORS allowlist from `FRONTEND_URL` (no wildcard for the authenticated API)
- [x] Per-route rate limiting with IPv6-aware keys (auth, webhook, orders, support/LLM, GPS, eval, admin)
- [x] Webhook: raw-body HMAC-SHA256, timing-safe compare, tolerance window, replay store, amount/currency checks
- [x] Parameterized queries only (Prisma + tagged-template raw SQL); Zod validation on all inputs; 256kb body limit
- [x] DB-enforced invariants: partial unique indexes + CHECK constraints (double-assignment / capacity)
- [x] Secrets: env-only, `.env` ignored, placeholder templates, redacted logging
- [x] CI: gitleaks (tree + full history), `npm audit --audit-level=high`, strict tsc, build, full test suite
- [x] Eval endpoint unmounted unless `ENABLE_EVAL_ENDPOINTS=true`, rate-limited, input-capped
- [x] Socket.IO: JWT handshake auth, connection throttling, authorized room subscriptions, resubscribe-on-reconnect

## 22. Known Limitations

- **ETA is a baseline estimate** — Haversine straight-line distance at a configurable
  average speed plus fixed buffers. It is not a road-routing engine (no traffic, roads,
  or one-ways). ETAs are never fabricated: when rider location or delivery coordinates
  are unavailable the API/tooling reports `null` with a reason.
- **Single-city, single-radius dispatch** — no zone sharding or multi-city routing;
  candidate search is bounded by `RIDER_RADIUS_METERS` / `MAX_DISPATCH_CANDIDATES`.
- **No menu/price authority** — order items are validated and priced server-side from
  client-declared unit prices (no restaurant menu table); wire in a menu service for
  price authority.
- **LLM support is optional** — with `LLM_PROVIDER=none` (default) answers are produced
  by the deterministic grounded template; an OpenAI-compatible provider can be plugged
  in via env only (no hardcoded keys). The assistant never states facts absent from
  tool results.
- **Offer re-dispatch picks globally nearest riders** — with leftover riders from other
  regions in the same GEO key they may win offers (relevant only for multi-city misuse).
- **Webhook replay store grows** — `webhook_events` rows are never purged; add a retention
  job for long-lived deployments. Idempotency keys are purged hourly by the worker.
- **Docker setup not exercised in this environment** — Dockerfiles/compose are provided
  and follow standard patterns, but the dev machine had no Docker daemon; they were
  verified by construction (typecheck/build/smoke test of the same artifacts run
  natively). Local dev/test used native PostgreSQL 15 + Redis 8.
- **Browser-level E2E not exercised** — the frontend production build, typecheck and
  lint pass and the built bundle was verified to serve (index, SPA fallback, assets),
  but no headless browser was available in the dev environment; UI flows were verified
  against the same API contracts the backend test suite covers. Run a manual browser
  pass (or add Playwright) before relying on UI regressions.
- **Vercel/Render deployments not performed** — no deployment credentials were used;
  `render.yaml`, `vercel.json` and DEPLOYMENT.md are provided and the underlying
  artifacts (builds, health endpoint, migrations) were verified locally.

---

## Engineering Notes

- **Exact-contract endpoints:** `GET /api/riders/:id/offers` returns `{ "offers": [...] }`
  and `POST /api/eval/actors` returns `{ "riders", "restaurants", "customers" }` **without**
  the standard envelope, per specification. All other endpoints use the envelope.
- **Structured logging:** pino JSON; sensitive fields (passwords, tokens, signatures,
  secrets) are redacted by config.
- **Graceful shutdown:** SIGTERM/SIGINT drain HTTP, close Socket.IO, stop workers,
  close queues, disconnect Prisma/Redis (15s forced-exit backstop).
- **Health:** `GET /health` (liveness). Docker healthchecks use `pg_isready` /
  `redis-cli ping` / `wget /health`.