import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1).default('redis://127.0.0.1:6379'),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('12h'),
  JWT_ISSUER: z.string().default('tomato-live'),
  JWT_AUDIENCE: z.string().default('tomato-live-api'),

  FRONTEND_URL: z.string().default(''),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(1),

  WEBHOOK_SECRET: z.string().min(1),
  WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().positive().default(300),

  DISPATCH_OFFER_TTL_SECONDS: z.coerce.number().int().positive().default(30),
  RIDER_OFFLINE_SECONDS: z.coerce.number().int().positive().default(60),
  RIDER_LOCATION_TTL_SECONDS: z.coerce.number().int().positive().default(120),
  RIDER_RADIUS_METERS: z.coerce.number().int().positive().default(5000),
  MAX_DISPATCH_CANDIDATES: z.coerce.number().int().positive().default(100),

  DELIVERY_FEE: z.coerce.number().nonnegative().default(30),
  ORDER_IDEMPOTENCY_SCOPE: z.string().default('order:create'),

  ETA_AVG_SPEED_KMH: z.coerce.number().positive().default(20),
  ETA_PREP_BUFFER_MIN: z.coerce.number().nonnegative().default(0),
  ETA_HANDOFF_BUFFER_MIN: z.coerce.number().nonnegative().default(3),

  LLM_PROVIDER: z.string().default('none'),
  LLM_API_KEY: z.string().optional().default(''),
  LLM_BASE_URL: z.string().optional().default(''),
  LLM_MODEL: z.string().optional().default(''),

  ENABLE_EVAL_ENDPOINTS: z.enum(['true', 'false']).default('false'),

  RUN_WORKERS_IN_API: z.enum(['true', 'false']).default('true'),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(8),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
  console.error(`Invalid environment configuration: ${issues}`);
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;