import { z } from 'zod';
import {
  timezone,
  localDate,
  instant,
  pageSchema,
  uuid,
} from '../common/schemas';

const fields = {
  name: z.string().trim().min(1).max(160),
  description: z.string().max(4000),
  type: z.string().trim().min(1).max(60),
  timezone,
  location: z.string().max(300),
  capacity: z.number().int().min(1).max(10000),
  active: z.boolean(),
  public: z.boolean(),
  approvalRequired: z.boolean(),
  pendingBlocks: z.boolean(),
  minDurationMinutes: z.number().int().min(5).max(1440),
  maxDurationMinutes: z.number().int().min(5).max(1440),
  slotIntervalMinutes: z.number().int().min(5).max(120),
  bufferBeforeMinutes: z.number().int().min(0).max(240),
  bufferAfterMinutes: z.number().int().min(0).max(240),
  minNoticeMinutes: z.number().int().min(0).max(43200),
  bookingHorizonDays: z.number().int().min(1).max(365),
  cancellationNoticeMinutes: z.number().int().min(0).max(43200),
  holdMinutes: z.number().int().min(1).max(60),
};
export const createResource = z
  .strictObject({
    ...fields,
    description: fields.description.default(''),
    type: fields.type.default('GENERAL'),
    location: fields.location.default(''),
    capacity: fields.capacity.default(1),
    active: fields.active.default(true),
    public: fields.public.default(true),
    approvalRequired: fields.approvalRequired.default(false),
    pendingBlocks: fields.pendingBlocks.default(true),
    minDurationMinutes: fields.minDurationMinutes.default(30),
    maxDurationMinutes: fields.maxDurationMinutes.default(480),
    slotIntervalMinutes: fields.slotIntervalMinutes.default(30),
    bufferBeforeMinutes: fields.bufferBeforeMinutes.default(0),
    bufferAfterMinutes: fields.bufferAfterMinutes.default(0),
    minNoticeMinutes: fields.minNoticeMinutes.default(0),
    bookingHorizonDays: fields.bookingHorizonDays.default(90),
    cancellationNoticeMinutes: fields.cancellationNoticeMinutes.default(0),
    holdMinutes: fields.holdMinutes.default(10),
  })
  .refine(
    (v) => v.maxDurationMinutes >= v.minDurationMinutes,
    'Maximum duration must be at least minimum duration',
  );
export const updateResource = z
  .strictObject(fields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field');
export const workingInterval = z
  .strictObject({
    startMinute: z.number().int().min(0).max(1439),
    endMinute: z.number().int().min(1).max(1440),
  })
  .refine((v) => v.startMinute < v.endMinute, 'End must follow start');
export const rules = z
  .strictObject({
    rules: z
      .array(
        z.strictObject({
          weekday: z.number().int().min(1).max(7),
          ...workingInterval.shape,
        }),
      )
      .max(70),
  })
  .superRefine((value, ctx) => {
    for (let day = 1; day <= 7; day++) {
      const items = value.rules
        .filter((r) => r.weekday === day)
        .sort((a, b) => a.startMinute - b.startMinute);
      if (
        items.some(
          (r, i) =>
            r.startMinute >= r.endMinute ||
            (i > 0 && r.startMinute < items[i - 1].endMinute),
        )
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'Working intervals must be valid and must not overlap',
        });
      }
    }
  });
export const exception = z
  .strictObject({
    date: localDate,
    kind: z.enum(['OPEN', 'CLOSED']),
    intervals: z.array(workingInterval).max(10).default([]),
    reason: z.string().max(500).default(''),
  })
  .superRefine((v, ctx) => {
    if (
      (v.kind === 'OPEN' && !v.intervals.length) ||
      (v.kind === 'CLOSED' && v.intervals.length)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'OPEN needs intervals; CLOSED must have none',
      });
    const sorted = [...v.intervals].sort(
      (a, b) => a.startMinute - b.startMinute,
    );
    if (sorted.some((r, i) => i > 0 && r.startMinute < sorted[i - 1].endMinute))
      ctx.addIssue({ code: 'custom', message: 'Intervals must not overlap' });
  });
export const block = z
  .strictObject({
    startAt: instant,
    endAt: instant,
    reason: z.string().max(500).default(''),
  })
  .refine(
    (v) => Date.parse(v.startAt) < Date.parse(v.endAt),
    'End must follow start',
  );
export const availabilityQuery = z.strictObject({
  date: localDate,
  days: z.coerce.number().int().min(1).max(7).default(1),
  durationMinutes: z.coerce.number().int().min(5).max(1440).default(30),
  quantity: z.coerce.number().int().min(1).max(10000).default(1),
});
export const resourceQuery = pageSchema.extend({
  active: z.enum(['true', 'false']).optional(),
});
export const assignment = z.strictObject({ userId: uuid });
export const resourceColumns: Record<string, string> = {
  name: 'name',
  description: 'description',
  type: 'type',
  timezone: 'timezone',
  location: 'location',
  capacity: 'capacity',
  active: 'active',
  public: 'public',
  approvalRequired: 'approval_required',
  pendingBlocks: 'pending_blocks',
  minDurationMinutes: 'min_duration_minutes',
  maxDurationMinutes: 'max_duration_minutes',
  slotIntervalMinutes: 'slot_interval_minutes',
  bufferBeforeMinutes: 'buffer_before_minutes',
  bufferAfterMinutes: 'buffer_after_minutes',
  minNoticeMinutes: 'min_notice_minutes',
  bookingHorizonDays: 'booking_horizon_days',
  cancellationNoticeMinutes: 'cancellation_notice_minutes',
  holdMinutes: 'hold_minutes',
};
