import { z } from 'zod';

const COMMON_PASSWORDS = new Set([
  'password1', 'password12', 'password123', 'password1234', 'password12345',
  '1234567890', '123456789a', 'qwerty123', 'letmein123', 'welcome123',
  'admin1234', 'root12345', 'test12345', 'abc123456', 'iloveyou1',
  'ninja1234', 'monkey123', 'shadow123', 'michael123', 'football123',
  'superman1', 'batman1234', 'trustno11', 'starwars1', 'whatever1',
  'tomato123', 'tomato1234', 'changeme1', 'passw0rd1', 'p@ssw0rd12',
]);

export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(128, 'Password must be at most 128 characters')
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), {
    message: 'Password must contain both letters and numbers',
  })
  .refine((p) => !COMMON_PASSWORDS.has(p.toLowerCase()), {
    message: 'Password is too common; choose a less predictable one',
  });

export const registerSchema = z.object({
  email: z.string().email().max(255),
  password: passwordSchema,
  name: z.string().min(1).max(200),
  phone: z.string().max(32).optional(),
  role: z.enum(['CUSTOMER', 'RESTAURANT', 'RIDER']).default('CUSTOMER'),
});

export const loginSchema = z.object({
  email: z.string().email(),
  // Login intentionally does not enforce the strength policy: rejecting weak
  // legacy passwords at login would leak the policy and aid enumeration.
  password: z.string().min(1).max(128),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;