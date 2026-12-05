import { z } from 'zod';
import { IANAZone } from 'luxon';

export const uuid = z.uuid();
export const timezone = z
  .string()
  .refine((v) => IANAZone.isValidZone(v), 'Use a valid IANA time zone');
export const instant = z.iso.datetime({ offset: true });
export const localDate = z.iso.date();
export const email = z.email().trim().toLowerCase().max(254);
export const password = z.string().min(12).max(128);
export const pageSchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  after: uuid.optional(),
});
export function pageResult<T extends { id: string }>(rows: T[], limit: number) {
  const data = rows.slice(0, limit);
  return {
    data,
    nextCursor: rows.length > limit ? data[data.length - 1].id : null,
  };
}
export const interval = z
  .strictObject({ startAt: instant, endAt: instant })
  .refine(
    (v) => Date.parse(v.startAt) < Date.parse(v.endAt),
    'endAt must follow startAt',
  );
