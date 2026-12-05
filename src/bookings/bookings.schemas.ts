import { z } from 'zod';
import { email, instant, pageSchema, uuid } from '../common/schemas';

export const createBooking = z
  .strictObject({
    resourceId: uuid,
    startAt: instant,
    endAt: instant,
    quantity: z.number().int().min(1).max(10000).default(1),
    notes: z.string().max(2000).default(''),
    customer: z
      .strictObject({ name: z.string().trim().min(1).max(120), email })
      .optional(),
  })
  .refine(
    (v) => Date.parse(v.startAt) < Date.parse(v.endAt),
    'End must follow start',
  );
export const rescheduleBooking = z
  .strictObject({
    startAt: instant,
    endAt: instant,
    version: z.number().int().positive(),
  })
  .refine(
    (v) => Date.parse(v.startAt) < Date.parse(v.endAt),
    'End must follow start',
  );
export const cancelBooking = z.strictObject({
  version: z.number().int().positive(),
  reason: z.string().max(500).default(''),
});
export const transitionBooking = z.strictObject({
  status: z.enum(['CONFIRMED', 'REJECTED', 'COMPLETED', 'NO_SHOW']),
  version: z.number().int().positive(),
});
export const confirmHold = z.strictObject({
  version: z.number().int().positive(),
});
export const bookingQuery = pageSchema.extend({
  organisationId: uuid.optional(),
  resourceId: uuid.optional(),
  status: z
    .enum([
      'HELD',
      'PENDING',
      'CONFIRMED',
      'CANCELLED',
      'REJECTED',
      'COMPLETED',
      'NO_SHOW',
      'EXPIRED',
    ])
    .optional(),
  from: instant.optional(),
  to: instant.optional(),
});
export const calendarQuery = z
  .strictObject({
    organisationId: uuid,
    from: instant,
    to: instant,
    resourceId: uuid.optional(),
  })
  .refine(
    (v) =>
      Date.parse(v.to) > Date.parse(v.from) &&
      Date.parse(v.to) - Date.parse(v.from) <= 31 * 86400000,
    'Calendar range must be between 0 and 31 days',
  );
export type CreateBooking = z.infer<typeof createBooking>;
