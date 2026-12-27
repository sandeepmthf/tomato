# Tomato Live — Deployment Guide

Target architecture:

| Component | Platform | Root directory | Notes |
|---|---|---|---|
| Frontend (React/Vite SPA) | **Vercel** | `frontend/` | Static + SPA rewrites |
| API (Express + Socket.IO + SSE) | **Render** web service | repo root | `RUN_WORKERS_IN_API=false` |
| Dispatch worker (BullMQ) | **Render** background worker | repo root | `npm run start:worker` |
| PostgreSQL | Render managed PG (or any PG 14+) | — | least-privilege role |
| Redis | Render Key Value (or Upstash/Redis Cloud) | — | `rediss://` (TLS) in production |

The repo intentionally keeps the backend at the root (it is a single, fully
tested package) and the frontend in `frontend/`. Vercel and Render both
support per-service root directories, so no monorepo tooling is required.

---

## 1. Frontend → Vercel

**Project settings**

| Setting | Value |
|---|---|
| Root Directory | `frontend` |
| Framework preset | Vite |
| Build command | `npm run build` |
| Output directory | `dist` |
| Install command | `npm ci` |

`frontend/vercel.json` already configures the SPA fallback
(`/(.*) → /index.html`) so nested client routes (`/orders/<id>/track`,
`/admin/dispatch`, …) resolve on hard refresh, plus immutable cache headers
for hashed assets.

**Environment variables (Vercel → Project → Settings → Environment Variables)**

| Variable | Example (production) | Secret? | Notes |
|---|---|---|---|
| `VITE_API_URL` | `https://tomato-api.onrender.com` | No (public) | Backend base URL, no trailing slash |
| `VITE_SOCKET_URL` | *(omit to reuse `VITE_API_URL`)* | No (public) | Socket.IO server URL |

Only these two `VITE_*` variables may exist. They are inlined into the
browser bundle at build time — **never** put backend secrets here.

After deploying, copy the Vercel origin (e.g. `https://tomato.vercel.app`)
into the backend's `FRONTEND_URL` (see below) — the API rejects
cross-origin browser calls from anywhere else.

---

## 2. Backend → Render

Use the included **`render.yaml`** blueprint (Render → New → Blueprint), or
configure services manually:

### API web service (`tomato-api`)

| Setting | Value |
|---|---|
| Root Directory | *(repo root)* |
| Runtime | Node |
| Build command | `npm ci && npx prisma generate && npm run build` |
| **Pre-deploy command** | `npx prisma migrate deploy` |
| Start command | `npm start` |
| Health check path | `/health` |

### Worker background service (`tomato-worker`)

| Setting | Value |
|---|---|
| Root Directory | *(repo root)* |
| Build command | `npm ci && npx prisma generate && npm run build` |
| Start command | `npm run start:worker` |

Scale workers horizontally (`--scale` or duplicate services); all workers and
API replicas share the same Redis queues. Duplicate dispatch jobs are safe:
workers are idempotent by database design.

### Migration strategy (explicit)

- Migrations run **once per deploy** via the API service's *pre-deploy
  command* — Render executes it a single time before new instances roll out,
  not per replica.
- Worker services **do not** run migrations.
- `prisma migrate deploy` is additive/forward-only and takes a Postgres
  advisory lock, so even accidental concurrent invocation is safe.
- Never run migrations from every scaled API replica: set
  `RUN_WORKERS_IN_API=false` (done in the blueprint) and keep migration
  execution in the pre-deploy hook only.

### Realtime on Render (Socket.IO + SSE)

- Render web services support WebSockets; Socket.IO upgrades transparently
  through the proxy. The client uses `transports: ['websocket', 'polling']`
  and automatically falls back to long-polling if upgrades are blocked.
- **Proxy timeouts**: Render idle disconnects long-lived connections. The
  socket.io-client is configured with `reconnectionAttempts: 10` and
  re-subscribes to order rooms on every `connect` (including after
  reconnects), so dropped connections self-heal. SSE sends heartbeat comments
  every 25s to keep proxies from closing idle streams.
- **Horizontal scaling**: Socket.IO rooms are process-local, but every
  tracking event is published on a Redis pub/sub channel (`tomato:realtime:events`)
  and fanned out by whichever API instance owns the client connection. Any
  API replica can serve any subscriber; the worker publishes assignment/status
  events through the same channel. No sticky sessions are required for
  correctness (they only reduce redundant pub/sub fan-out).

---

## 3. Environment variable matrix

`S` = secret, `R` = required, `P` = public (safe in browser/docs), `D` = safe default.

### Backend (Render API + worker)

| Variable | API | Worker | S | R | P | Default | Notes |
|---|:-:|:-:|:-:|:-:|:-:|---|---|
| `NODE_ENV` | ✓ | ✓ | | | ✓ | `development` | set `production` |
| `PORT` | ✓ | | | | ✓ | `3000` | Render injects/overrides |
| `LOG_LEVEL` | ✓ | ✓ | | | ✓ | `info` | |
| `DATABASE_URL` | ✓ | ✓ | **S** | **R** | | — | Render PG `connectionString`; add `?sslmode=require` if provider demands TLS |
| `REDIS_URL` | ✓ | ✓ | **S** | **R** | | `redis://127.0.0.1:6379` | use `rediss://` for TLS providers |
| `JWT_SECRET` | ✓ | ✓ | **S** | **R** | | — | ≥32 chars; `generateValue: true` in blueprint |
| `JWT_EXPIRES_IN` | ✓ | | | | ✓ | `12h` | |
| `JWT_ISSUER` / `JWT_AUDIENCE` | ✓ | ✓ | | | ✓ | `tomato-live` / `tomato-live-api` | validated on every request |
| `WEBHOOK_SECRET` | ✓ | ✓ | **S** | **R** | | — | HMAC key for payment webhooks |
| `WEBHOOK_TOLERANCE_SECONDS` | ✓ | | | | ✓ | `300` | replay window |
| `FRONTEND_URL` | ✓ | | | | ✓ | *(empty → cross-origin blocked)* | comma-separated allowed origins |
| `TRUST_PROXY_HOPS` | ✓ | ✓ | | | ✓ | `1` | Render/Vercel proxy hops for rate-limit IPs |
| `DISPATCH_OFFER_TTL_SECONDS` | ✓ | ✓ | | | ✓ | `30` | |
| `RIDER_OFFLINE_SECONDS` | ✓ | ✓ | | | ✓ | `60` | |
| `RIDER_LOCATION_TTL_SECONDS` | ✓ | ✓ | | | ✓ | `120` | |
| `RIDER_RADIUS_METERS` | ✓ | ✓ | | | ✓ | `5000` | |
| `MAX_DISPATCH_CANDIDATES` | ✓ | ✓ | | | ✓ | `100` | |
| `DELIVERY_FEE` | ✓ | | | | ✓ | `30` | |
| `ETA_AVG_SPEED_KMH` | ✓ | | | | ✓ | `20` | |
| `ETA_HANDOFF_BUFFER_MIN` | ✓ | | | | ✓ | `3` | |
| `ETA_PREP_BUFFER_MIN` | ✓ | | | | ✓ | `0` | |
| `LLM_PROVIDER` | ✓ | | | | ✓ | `none` | `none` = deterministic grounded answers |
| `LLM_API_KEY` | ✓ | | **S** | | | *(empty)* | only when provider ≠ none |
| `LLM_BASE_URL` | ✓ | | | | ✓ | OpenAI-compatible default | |
| `LLM_MODEL` | ✓ | | | | ✓ | `gpt-4o-mini` | |
| `ENABLE_EVAL_ENDPOINTS` | ✓ | | | | ✓ | `false` | keep `false` in production |
| `RUN_WORKERS_IN_API` | ✓ | | | | ✓ | `true` | set `false` on Render (worker service exists) |
| `WORKER_CONCURRENCY` | | ✓ | | | ✓ | `8` | |

### Frontend (Vercel)

| Variable | S | R | P | Default | Notes |
|---|:-:|:-:|:-:|---|---|
| `VITE_API_URL` | | **R** | **P** | `http://localhost:3000` (dev) | public backend URL |
| `VITE_SOCKET_URL` | | | **P** | = `VITE_API_URL` | public Socket.IO URL |

**Forbidden in frontend env:** `JWT_SECRET`, `WEBHOOK_SECRET`, `DATABASE_URL`,
`REDIS_URL`, `LLM_API_KEY`, any private credential. The Vite build inlines
`VITE_*` values into the public bundle.

---

## 4. Database & Redis notes

- **PostgreSQL**: create a least-privilege role for the app (no superuser).
  Render's `connectionString` already uses a dedicated role. For hosted PGs
  requiring TLS, append `?sslmode=require` (Prisma honors it). Do not expose
  the DB port publicly; Render networks services privately.
- **Redis**: production instances must require TLS (`rediss://`) and/or a
  password. Queue payloads contain only UUIDs/order ids — no secrets, no
  PII beyond what the dispatch logic needs. `maxmemoryPolicy: noeviction`
  (blueprint) ensures jobs are never evicted.

## 5. Deployment sequence

1. Push the repo (after review) to GitHub.
2. Render → New Blueprint → select repo → apply `render.yaml`.
3. In Render dashboards set `WEBHOOK_SECRET`, `FRONTEND_URL` (placeholder ok
   for now), and any `LLM_*` values.
4. Deploy API + worker; verify `GET https://<api>/health` and `/docs`.
5. Vercel → import repo → root directory `frontend` → set `VITE_API_URL`
   (and optionally `VITE_SOCKET_URL`) → deploy.
6. Update Render `FRONTEND_URL` to the Vercel origin; restart API.
7. Smoke test through the UI: register customer + restaurant + rider, place
   an order, confirm payment (provider webhook or `scripts/simulate-payment.sh`
   against the deployed API with the server-side secret), watch dispatch and
   live tracking.
8. Keep `ENABLE_EVAL_ENDPOINTS=false` in production.

## 6. Rollback

- Render: roll back to a previous deploy from the dashboard (migrations are
  forward-only; roll back code first, and only revert migrations with a
  dedicated down-migration if absolutely necessary).
- Vercel: instant rollback to any previous deployment.