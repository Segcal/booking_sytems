import { z } from 'zod';
import { email, pageSchema, timezone } from '../common/schemas';
export const createOrganisation = z.strictObject({
  name: z.string().trim().min(1).max(160),
  slug: z.string().regex(/^[a-z0-9-]{3,80}$/),
  timezone,
});
export const updateOrganisation = createOrganisation
  .pick({ name: true, timezone: true })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field');
export const member = z.strictObject({
  email,
  role: z.enum(['MANAGER', 'STAFF']).default('STAFF'),
});
export const memberUpdate = z.strictObject({
  role: z.enum(['MANAGER', 'STAFF']),
});
export const orgPage = pageSchema;
