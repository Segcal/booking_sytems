import { z } from 'zod';

export const environmentSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().min(0).max(65535).default(3000),
    DATABASE_URL: z
      .url()
      .refine((v) => /^postgres(ql)?:/.test(v), 'Use a PostgreSQL URL'),
    JWT_SECRET: z
      .string()
      .min(32)
      .refine(
        (value) => !value.startsWith('replace_'),
        'Generate a random signing secret',
      ),
    FRONTEND_URL: z.url().default('http://localhost:5173'),
    CORS_ORIGINS: z.string().default('http://localhost:5173'),
    MAIL_FROM: z.email().default('bookings@example.com'),
    MAIL_TRANSPORT: z.enum(['file', 'smtp']).default('file'),
    MAIL_DIRECTORY: z.string().default('var/mail'),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    SMTP_SECURE: z.enum(['true', 'false']).default('false'),
    THROTTLE_LIMIT: z.coerce.number().int().positive().default(120),
    TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  })
  .superRefine((env, ctx) => {
    if (env.MAIL_TRANSPORT === 'smtp' && !env.SMTP_HOST) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_HOST'],
        message: 'SMTP_HOST is required for SMTP',
      });
    }
    if (env.NODE_ENV === 'production' && env.MAIL_TRANSPORT === 'file') {
      ctx.addIssue({
        code: 'custom',
        path: ['MAIL_TRANSPORT'],
        message: 'Configure SMTP in production',
      });
    }
  });

export function validateEnvironment(input: Record<string, unknown>) {
  const result = environmentSchema.safeParse(input);
  if (!result.success) {
    // Report field names and validation messages, never environment values.
    throw new Error(
      `Invalid configuration: ${result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  return result.data;
}
