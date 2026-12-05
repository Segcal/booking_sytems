import {
  blockingIntervals,
  generateSlots,
  overlaps,
  peakQuantity,
  slotProblem,
  wallInstants,
  type ScheduleData,
} from './scheduling.engine';
import type { BookingRow, ResourceRow, RuleRow } from '../database/models';

const resource = {
  active: true,
  capacity: 1,
  timezone: 'Africa/Lagos',
  min_duration_minutes: 30,
  max_duration_minutes: 480,
  slot_interval_minutes: 30,
  min_notice_minutes: 0,
  booking_horizon_days: 90,
  buffer_before_minutes: 0,
  buffer_after_minutes: 0,
} as ResourceRow;
const now = Date.parse('2027-01-01T00:00:00Z');
const data: ScheduleData = {
  rules: Array.from(
    { length: 7 },
    (_, i) =>
      ({ weekday: i + 1, start_minute: 480, end_minute: 1080 }) as RuleRow,
  ),
  exceptions: [],
  blocks: [],
  bookings: [],
};
const at = (time: string) => Date.parse(`2027-01-04T${time}:00+01:00`);
const request = { start: at('09:00'), end: at('10:00'), quantity: 1 };

describe('Scheduling invariants', () => {
  it('uses half-open intervals', () => {
    expect(overlaps({ start: 0, end: 10 }, { start: 10, end: 20 })).toBe(false);
  });
  it('calculates peak occupancy rather than adding sequential reservations', () => {
    expect(
      peakQuantity(
        [
          { start: 0, end: 10, quantity: 2 },
          { start: 10, end: 20, quantity: 2 },
        ],
        { start: 0, end: 20 },
      ),
    ).toBe(2);
    expect(
      peakQuantity([
        { start: 0, end: 11, quantity: 2 },
        { start: 10, end: 20, quantity: 2 },
      ]),
    ).toBe(4);
  });
  it('ignores expired holds without depending on a worker', () => {
    const bookings = [
      {
        id: 'hold',
        blocks_capacity: true,
        status: 'HELD',
        hold_expires_at: new Date(now),
        effective_start: new Date(0),
        effective_end: new Date(now + 1),
        quantity: 1,
      },
    ] as BookingRow[];
    expect(blockingIntervals(bookings, now)).toEqual([]);
    expect(blockingIntervals(bookings, now - 1)).toHaveLength(1);
  });
  it('accepts valid slots and rejects invalid duration, notice and alignment', () => {
    expect(slotProblem(resource, request, data, now)).toBeNull();
    expect(
      slotProblem(
        resource,
        { ...request, end: request.start + 60000 },
        data,
        now,
      ),
    ).toBe('INVALID_DURATION');
    expect(slotProblem(resource, request, data, request.start + 1)).toBe(
      'MINIMUM_NOTICE',
    );
    expect(
      slotProblem(
        resource,
        { ...request, start: request.start + 60000 },
        data,
        now,
      ),
    ).toBe('SLOT_ALIGNMENT');
  });
  it('requires preparation and cleanup buffers to fit opening hours', () => {
    expect(
      slotProblem(
        { ...resource, buffer_before_minutes: 30 },
        { ...request, start: at('08:00'), end: at('09:00') },
        data,
        now,
      ),
    ).toBe('OUTSIDE_WORKING_HOURS');
  });
  it('gives date exceptions precedence over weekly hours', () => {
    expect(
      slotProblem(
        resource,
        request,
        {
          ...data,
          exceptions: [
            { local_date: '2027-01-04', kind: 'CLOSED', intervals: [] } as any,
          ],
        },
        now,
      ),
    ).toBe('OUTSIDE_WORKING_HOURS');
    expect(
      slotProblem(
        resource,
        request,
        {
          ...data,
          rules: [],
          exceptions: [
            {
              local_date: '2027-01-04',
              kind: 'OPEN',
              intervals: [{ startMinute: 480, endMinute: 1080 }],
            } as any,
          ],
        },
        now,
      ),
    ).toBeNull();
  });
  it('blocks maintenance periods without disclosing another booking', () => {
    expect(
      slotProblem(
        resource,
        request,
        {
          ...data,
          blocks: [
            {
              start_at: new Date(request.start),
              end_at: new Date(request.end),
            } as any,
          ],
        },
        now,
      ),
    ).toBe('BLOCKED_PERIOD');
  });
  it('supports adjacent opening intervals across midnight', () => {
    const overnight = {
      ...data,
      rules: [
        { weekday: 1, start_minute: 1380, end_minute: 1440 },
        { weekday: 2, start_minute: 0, end_minute: 120 },
      ] as RuleRow[],
    };
    expect(
      slotProblem(
        resource,
        {
          start: at('23:30'),
          end: Date.parse('2027-01-05T00:30:00+01:00'),
          quantity: 1,
        },
        overnight,
        now,
      ),
    ).toBeNull();
  });
  it('skips nonexistent DST times and distinguishes repeated local times', () => {
    expect(wallInstants('2027-03-14', 150, 'America/New_York')).toEqual([]);
    const repeated = wallInstants('2027-11-07', 90, 'America/New_York');
    expect(repeated).toHaveLength(2);
    expect(repeated[1] - repeated[0]).toBe(3600000);
    const dst = { ...resource, timezone: 'America/New_York' };
    const slots = generateSlots(
      dst,
      {
        ...data,
        rules: [{ weekday: 7, start_minute: 0, end_minute: 240 }] as RuleRow[],
      },
      '2027-11-07',
      1,
      30,
      1,
      Date.parse('2027-11-01T00:00:00Z'),
    );
    expect(slots.filter((s) => s.localStart.includes('T01:30'))).toHaveLength(
      2,
    );
  });
  it('treats back-to-back capacity reservations correctly', () => {
    const bookings = [
      {
        id: 'a',
        blocks_capacity: true,
        status: 'CONFIRMED',
        effective_start: new Date(at('09:00')),
        effective_end: new Date(at('10:00')),
        quantity: 2,
      },
      {
        id: 'b',
        blocks_capacity: true,
        status: 'CONFIRMED',
        effective_start: new Date(at('10:00')),
        effective_end: new Date(at('11:00')),
        quantity: 2,
      },
    ] as BookingRow[];
    expect(
      slotProblem(
        { ...resource, capacity: 3 },
        { start: at('09:00'), end: at('11:00'), quantity: 1 },
        { ...data, bookings },
        now,
      ),
    ).toBeNull();
    expect(
      slotProblem(
        { ...resource, capacity: 3 },
        { start: at('09:00'), end: at('11:00'), quantity: 2 },
        { ...data, bookings },
        now,
      ),
    ).toBe('SLOT_UNAVAILABLE');
  });
  it('does not join disjoint opening windows across a repeated DST hour', () => {
    const dst = {
      ...resource,
      timezone: 'America/New_York',
      min_duration_minutes: 5,
      slot_interval_minutes: 5,
    };
    const narrow = {
      ...data,
      rules: [{ weekday: 7, start_minute: 90, end_minute: 105 }] as RuleRow[],
    };
    const slots = generateSlots(
      dst,
      narrow,
      '2027-11-07',
      1,
      5,
      1,
      Date.parse('2027-11-01T00:00:00Z'),
    );
    expect(slots).toHaveLength(6);
    expect(
      slots.every((slot) =>
        [30, 35, 40].includes(new Date(slot.startAt).getUTCMinutes()),
      ),
    ).toBe(true);
    expect(
      slotProblem(
        dst,
        {
          start: Date.parse('2027-11-07T01:40:00-04:00'),
          end: Date.parse('2027-11-07T01:35:00-05:00'),
          quantity: 1,
        },
        narrow,
        Date.parse('2027-11-01T00:00:00Z'),
      ),
    ).toBe('OUTSIDE_WORKING_HOURS');
  });
  it('preserves valid opening minutes after a nonexistent spring boundary', () => {
    const dst = { ...resource, timezone: 'America/New_York' };
    const spring = {
      ...data,
      rules: [{ weekday: 7, start_minute: 120, end_minute: 240 }] as RuleRow[],
    };
    const slots = generateSlots(
      dst,
      spring,
      '2027-03-14',
      1,
      30,
      1,
      Date.parse('2027-03-01T00:00:00Z'),
    );
    expect(slots).toHaveLength(2);
    expect(slots.every((slot) => slot.localStart.includes('T03:'))).toBe(true);
  });
});
