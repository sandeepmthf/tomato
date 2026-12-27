import { createHash } from 'crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { ConflictError } from './errors';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export function computeRequestHash(body: unknown): string {
  const canonical = canonicalize(body);
  return createHash('sha256').update(canonical).digest('hex');
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`).join(',')}}`;
}

export interface IdempotencyOutcome<T> {
  status: number;
  body: T;
  replayed: boolean;
}

/**
 * Executes `handler` exactly-once per (scope, key).
 *
 * The idempotency row and the handler's writes share one transaction, so a failed
 * handler leaves no trace and the key can be retried. A concurrent duplicate insert
 * blocks on the unique index until the winner commits, then observes the stored
 * response and replays it. Reusing a key with a different request hash is rejected.
 */
export async function withIdempotency<T>(
  prisma: PrismaClient,
  scope: string,
  key: string,
  requestHash: string,
  handler: (tx: Prisma.TransactionClient) => Promise<{ status: number; body: T }>,
): Promise<IdempotencyOutcome<T>> {
  const existing = await prisma.idempotencyKey.findUnique({
    where: { scope_key: { scope, key } },
  });

  if (existing) {
    return resolveExisting<T>(existing, requestHash);
  }

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.idempotencyKey.create({
        data: {
          scope,
          key,
          requestHash,
          expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
        },
      });

      const result = await handler(tx);

      await tx.idempotencyKey.update({
        where: { scope_key: { scope, key } },
        data: {
          responseStatus: result.status,
          responseBody: result.body as unknown as Prisma.InputJsonValue,
        },
      });

      return { ...result, replayed: false } satisfies IdempotencyOutcome<T>;
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const row = await prisma.idempotencyKey.findUnique({
        where: { scope_key: { scope, key } },
      });
      if (row) {
        return resolveExisting<T>(row, requestHash);
      }
      throw new ConflictError('Idempotency key conflict');
    }
    throw err;
  }
}

function resolveExisting<T>(
  row: { requestHash: string; responseStatus: number | null; responseBody: Prisma.JsonValue | null },
  requestHash: string,
): IdempotencyOutcome<T> {
  if (row.requestHash !== requestHash) {
    throw new ConflictError('Idempotency key has already been used with a different request payload');
  }
  if (row.responseStatus === null || row.responseBody === null) {
    throw new ConflictError('Idempotency key is currently being processed; retry shortly');
  }
  return {
    status: row.responseStatus,
    body: row.responseBody as unknown as T,
    replayed: true,
  };
}

export async function purgeExpiredIdempotencyKeys(prisma: PrismaClient): Promise<number> {
  const result = await prisma.idempotencyKey.deleteMany({
    where: { expiresAt: { lt: new Date() } },
  });
  return result.count;
}