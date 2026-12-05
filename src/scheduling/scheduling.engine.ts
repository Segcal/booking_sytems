import { DateTime } from 'luxon';
import type {
  BlockRow,
  BookingRow,
  ExceptionRow,
  ResourceRow,
  RuleRow,
} from '../database/models';

export interface TimeInterval {
  start: number;
  end: number;
  quantity?: number;
}
export interface ScheduleData {
  rules: RuleRow[];
  exceptions: ExceptionRow[];
  blocks: BlockRow[];
  bookings: BookingRow[];
}
export interface SlotRequest {
  start: number;
  end: number;
  quantity: number;
}

export function overlaps(a: TimeInterval, b: TimeInterval) {
  return a.start < b.end && a.end > b.start;
}

/** Peak concurrent occupancy, not the sum of all bookings that touch a long request. */
export function peakQuantity(
  intervals: TimeInterval[],
  window?: TimeInterval,
): number {
  const events: { at: number; delta: number }[] = [];
  for (const i of intervals) {
    const start = window ? Math.max(i.start, window.start) : i.start;
    const end = window ? Math.min(i.end, window.end) : i.end;
    if (start >= end) continue;
    events.push(
      { at: start, delta: i.quantity ?? 1 },
      { at: end, delta: -(i.quantity ?? 1) },
    );
  }
  // End events precede start events at the same instant: [start,end).
  events.sort((a, b) => a.at - b.at || a.delta - b.delta);
  let current = 0,
    peak = 0;
  for (const event of events) {
    current += event.delta;
    peak = Math.max(peak, current);
  }
  return peak;
}

/** Gaps produce no instant; repeated local times produce both instants. */
export function wallInstants(
  date: string,
  minute: number,
  zone: string,
): number[] {
  if (minute === 1440)
    return wallInstants(
      DateTime.fromISO(date).plus({ days: 1 }).toISODate()!,
      0,
      zone,
    );
  const [year, month, day] = date.split('-').map(Number);
  const hour = Math.floor(minute / 60),
    min = minute % 60;
  const value = DateTime.fromObject(
    { year, month, day, hour, minute: min },
    { zone },
  );
  if (
    !value.isValid ||
    value.toISODate() !== date ||
    value.hour !== hour ||
    value.minute !== min
  )
    return [];
  return value
    .getPossibleOffsets()
    .map((v) => v.toMillis())
    .sort((a, b) => a - b);
}

const windowCache = new WeakMap<ScheduleData, Map<string, TimeInterval[]>>();

export function openingWindows(
  date: string,
  zone: string,
  data: ScheduleData,
): TimeInterval[] {
  let cache = windowCache.get(data);
  if (!cache) {
    cache = new Map();
    windowCache.set(data, cache);
  }
  const key = `${zone}:${date}`;
  if (!cache.has(key))
    cache.set(key, calculateOpeningWindows(date, zone, data));
  return cache.get(key)!;
}

function calculateOpeningWindows(
  date: string,
  zone: string,
  data: ScheduleData,
): TimeInterval[] {
  const exception = data.exceptions.find((e) => e.local_date === date);
  if (exception?.kind === 'CLOSED') return [];
  const weekday = DateTime.fromISO(date, { zone }).weekday;
  const intervals = exception
    ? exception.intervals
    : data.rules
        .filter((r) => r.weekday === weekday)
        .map((r) => ({ startMinute: r.start_minute, endMinute: r.end_minute }));
  const dayStart = DateTime.fromISO(date, { zone }).startOf('day');
  const dayEnd = dayStart.plus({ days: 1 }).startOf('day');
  if (!dayStart.isValid || dayStart.toISODate() !== date) return [];
  if (dayStart.offset !== dayEnd.minus({ milliseconds: 1 }).offset) {
    // On a DST transition day, a wall-time interval can map to disjoint UTC windows.
    // Evaluate real minutes once per resource/date; this also retains valid times after a spring gap.
    const result: TimeInterval[] = [];
    let start: number | null = null;
    for (let at = dayStart.toMillis(); at < dayEnd.toMillis(); at += 60000) {
      const local = DateTime.fromMillis(at, { zone });
      const minute = local.hour * 60 + local.minute;
      const open = intervals.some(
        (i) => minute >= i.startMinute && minute < i.endMinute,
      );
      if (open && start === null) start = at;
      if (!open && start !== null) {
        result.push({ start, end: at });
        start = null;
      }
    }
    if (start !== null) result.push({ start, end: dayEnd.toMillis() });
    return result;
  }
  return intervals.flatMap((i) => {
    const starts = wallInstants(date, i.startMinute, zone),
      ends = wallInstants(date, i.endMinute, zone);
    return starts.length && ends.length
      ? [{ start: starts[0], end: ends[ends.length - 1] }]
      : [];
  });
}

export function blockingIntervals(
  bookings: BookingRow[],
  now: number,
  excludeId?: string,
): TimeInterval[] {
  return bookings
    .filter(
      (b) =>
        b.id !== excludeId &&
        b.blocks_capacity &&
        (b.status !== 'HELD' || b.hold_expires_at!.getTime() > now),
    )
    .map((b) => ({
      start: b.effective_start.getTime(),
      end: b.effective_end.getTime(),
      quantity: b.quantity,
    }));
}

export function slotProblem(
  resource: ResourceRow,
  input: SlotRequest,
  data: ScheduleData,
  now: number,
  excludeId?: string,
): string | null {
  const duration = (input.end - input.start) / 60000;
  if (!resource.active) return 'RESOURCE_INACTIVE';
  if (
    input.end <= input.start ||
    duration < resource.min_duration_minutes ||
    duration > resource.max_duration_minutes ||
    !Number.isInteger(duration)
  )
    return 'INVALID_DURATION';
  if (input.quantity > resource.capacity || input.quantity < 1)
    return 'CAPACITY_EXCEEDED';
  if (input.start < now + resource.min_notice_minutes * 60000)
    return 'MINIMUM_NOTICE';
  const horizon = DateTime.fromMillis(now, { zone: resource.timezone })
    .plus({ days: resource.booking_horizon_days })
    .toMillis();
  if (input.end > horizon) return 'BOOKING_HORIZON';
  const localStart = DateTime.fromMillis(input.start, {
    zone: resource.timezone,
  });
  if (
    localStart.second !== 0 ||
    localStart.millisecond !== 0 ||
    (localStart.hour * 60 + localStart.minute) %
      resource.slot_interval_minutes !==
      0
  )
    return 'SLOT_ALIGNMENT';
  const effective = {
    start: input.start - resource.buffer_before_minutes * 60000,
    end: input.end + resource.buffer_after_minutes * 60000,
  };
  const firstDate = DateTime.fromMillis(effective.start, {
    zone: resource.timezone,
  }).startOf('day');
  const lastDate = DateTime.fromMillis(effective.end - 1, {
    zone: resource.timezone,
  }).startOf('day');
  const open: TimeInterval[] = [];
  for (let date = firstDate; date <= lastDate; date = date.plus({ days: 1 }))
    open.push(...openingWindows(date.toISODate()!, resource.timezone, data));
  open.sort((a, b) => a.start - b.start);
  let coveredUntil = effective.start;
  for (const interval of open) {
    if (interval.start > coveredUntil) break;
    coveredUntil = Math.max(coveredUntil, interval.end);
  }
  if (coveredUntil < effective.end) return 'OUTSIDE_WORKING_HOURS';
  if (
    data.blocks.some((b) =>
      overlaps(effective, {
        start: b.start_at.getTime(),
        end: b.end_at.getTime(),
      }),
    )
  )
    return 'BLOCKED_PERIOD';
  if (
    peakQuantity(blockingIntervals(data.bookings, now, excludeId), effective) +
      input.quantity >
    resource.capacity
  )
    return 'SLOT_UNAVAILABLE';
  return null;
}

export function generateSlots(
  resource: ResourceRow,
  data: ScheduleData,
  date: string,
  days: number,
  duration: number,
  quantity: number,
  now: number,
  excludeId?: string,
  limit = 2000,
) {
  const slots: {
    startAt: string;
    endAt: string;
    localStart: string;
    localEnd: string;
    timezone: string;
  }[] = [];
  for (let day = 0; day < days; day++) {
    const local = DateTime.fromISO(date, { zone: resource.timezone }).plus({
      days: day,
    });
    for (
      let minute = 0;
      minute < 1440;
      minute += resource.slot_interval_minutes
    ) {
      for (const start of wallInstants(
        local.toISODate()!,
        minute,
        resource.timezone,
      )) {
        const end = start + duration * 60000;
        if (
          slotProblem(resource, { start, end, quantity }, data, now, excludeId)
        )
          continue;
        slots.push({
          startAt: new Date(start).toISOString(),
          endAt: new Date(end).toISOString(),
          localStart: DateTime.fromMillis(start, {
            zone: resource.timezone,
          }).toISO()!,
          localEnd: DateTime.fromMillis(end, {
            zone: resource.timezone,
          }).toISO()!,
          timezone: resource.timezone,
        });
      }
    }
  }
  return slots
    .sort((a, b) => a.startAt.localeCompare(b.startAt))
    .slice(0, limit);
}
