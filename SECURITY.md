# Tomato Live — Security Policy

## Supported versions

| Version | Supported |
|---|---|
| main (latest) | ✅ |
| < main | ❌ |

## Reporting a vulnerability

Please **do not** open public issues for security findings.

Email the maintainers (see GitHub profile) with:

1. Description and impact
2. Reproduction steps (POC welcome)
3. Affected commit/version

We aim to acknowledge within 72 hours and ship fixes for critical issues as
fast as verified. Credit is given unless you prefer anonymity.

## Security model summary

- **Authentication**: JWT (HS256, algorithm-pinned verification), issuer and
  audience validated, configurable expiration (default 12h), bcrypt password
  hashing (cost 10), password strength policy (≥10 chars, letters+numbers,
  common-password blocklist), generic login errors, login/register rate
  limits.
- **Authorization**: role guards on every route; object-level checks for
  order ownership, restaurant ownership, rider self-access, and tracking
  room subscriptions (IDOR-tested).
- **Transport**: CORS restricted to an explicit `FRONTEND_URL` allowlist
  (Bearer-token auth, no cookies → no CSRF surface); strict CSP
  (`default-src 'none'`) on `/api`; Helmet security headers; `trust proxy`
  limited to the real proxy hop count.
- **Payments**: webhook signatures computed over the **exact raw body**
  (HMAC-SHA256), timing-safe comparison, ±300s tolerance window, event-id
  replay store, amount+currency verification, single-transaction state
  transitions. No signature bypass paths exist.
- **Concurrency safety**: business invariants (no double assignment, capacity
  bounds, single active offer) are enforced by PostgreSQL partial unique
  indexes, CHECK constraints and row locks — not by application checks alone.
- **Rate limiting**: per-route limiters (auth, webhook, order creation,
  support/LLM, GPS pings, eval, admin) with IPv6-aware key generation.
- **Secrets**: environment-only configuration; `.env` gitignored; templates
  use placeholders; CI runs gitleaks over the working tree **and full
  history** plus `npm audit --audit-level=high`.
- **Logging**: pino JSON with redaction of passwords, tokens, signatures and
  secrets; payment payloads and webhook secrets are never logged.
- **Eval surface**: `POST /api/eval/actors` is unmounted entirely unless
  `ENABLE_EVAL_ENDPOINTS=true`, is rate-limited, and input-capped.

## Scanning locally

```bash
bash scripts/scan-secrets.sh   # gitleaks (preferred) or pattern fallback
npm audit --omit=dev --audit-level=high
npx tsc --noEmit && npm run build && npx jest --runInBand
```

## Known security-relevant limitations

- Rate limiting uses the in-memory store (single-instance). For multiple API
  replicas, switch `express-rate-limit` to a Redis store (shared Redis is
  already a dependency).
- Socket.IO connection throttling is per-process in-memory.
- The AI support assistant is grounded by construction (single-shot
  completion over tool results; the model cannot call tools or query the
  database). Prompt-injection surface is limited to answer phrasing; system
  prompt forbids inventing facts.