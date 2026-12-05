import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { instant, uuid } from '../common/schemas';
import { ApiError } from '../common/api-error';
import { AccessService } from '../organisations/access.service';
import { SchedulingRepository } from '../scheduling/scheduling.repository';
import {
  openingWindows,
  type TimeInterval,
} from '../scheduling/scheduling.engine';
import type { ResourceRow } from '../database/models';

export const reportQuery = z
  .strictObject({ from: instant, to: instant, resourceId: uuid.optional() })
  .refine(
    (v) =>
      Date.parse(v.to) > Date.parse(v.from) &&
      Date.parse(v.to) - Date.parse(v.from) <= 93 * 86400000,
    'Report range must be between 0 and 93 days',
  );

export function availableMinutes(
  open: TimeInterval[],
  blocks: TimeInterval[],
  range: TimeInterval,
) {
  let total = 0;
  for (const window of open) {
    const start = Math.max(window.start, range.start),
      end = Math.min(window.end, range.end);
    if (start >= end) continue;
    let cursor = start;
    for (const block of [...blocks].sort((a, b) => a.start - b.start)) {
      if (block.end <= cursor || block.start >= end) continue;
      total += Math.max(0, block.start - cursor);
      cursor = Math.min(end, Math.max(cursor, block.end));
    }
    total += Math.max(0, end - cursor);
  }
  return total / 60000;
}

@Injectable()
export class ReportsService {
  constructor(
    private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly schedules: SchedulingRepository,
  ) {}
  async bookings(
    userId: string,
    orgId: string,
    input: z.infer<typeof reportQuery>,
  ) {
    const role = await this.access.membership(userId, orgId);
    const resources: ResourceRow[] = await this.db.query(
      `SELECT r.* FROM resources r WHERE r.organisation_id=$1 AND ($2::uuid IS NULL OR r.id=$2)
      AND ($3::boolean OR EXISTS(SELECT 1 FROM resource_assignments a WHERE a.resource_id=r.id AND a.user_id=$4)) ORDER BY r.id LIMIT 201`,
      [orgId, input.resourceId ?? null, role === 'MANAGER', userId],
    );
    if (resources.length > 200)
      throw new ApiError(
        400,
        'RANGE_TOO_LARGE',
        'Filter the report by resource',
      );
    const ids = resources.map((r) => r.id);
    const byStatus = await this.db.query(
      `SELECT CASE WHEN status='HELD' AND hold_expires_at<=clock_timestamp() THEN 'EXPIRED' ELSE status END AS status,count(*)::int AS count
      FROM bookings WHERE organisation_id=$1 AND resource_id=ANY($2::uuid[]) AND start_at<$4 AND end_at>$3 GROUP BY 1`,
      [orgId, ids, input.from, input.to],
    );
    const booked: { resource_id: string; minutes: string }[] =
      await this.db.query(
        `SELECT resource_id,
      coalesce(sum(extract(epoch FROM (least(end_at,$4::timestamptz)-greatest(start_at,$3::timestamptz)))/60*quantity),0)::text AS minutes
      FROM bookings WHERE organisation_id=$1 AND resource_id=ANY($2::uuid[]) AND start_at<$4 AND end_at>$3
      AND status IN ('CONFIRMED','COMPLETED','NO_SHOW') GROUP BY resource_id`,
        [orgId, ids, input.from, input.to],
      );
    const range = { start: Date.parse(input.from), end: Date.parse(input.to) };
    const schedules = await this.schedules.loadMany(
      ids,
      new Date(input.from),
      new Date(input.to),
    );
    const byResource = [];
    for (const resource of resources) {
      const data = schedules.get(resource.id)!;
      const windows: TimeInterval[] = [];
      const first = DateTime.fromISO(input.from)
        .setZone(resource.timezone)
        .startOf('day');
      const last = DateTime.fromISO(input.to).setZone(resource.timezone);
      for (let date = first; date < last; date = date.plus({ days: 1 }))
        windows.push(
          ...openingWindows(date.toISODate()!, resource.timezone, data),
        );
      const capacityMinutes =
        availableMinutes(
          windows,
          data.blocks.map((b) => ({
            start: b.start_at.getTime(),
            end: b.end_at.getTime(),
          })),
          range,
        ) * resource.capacity;
      const bookedMinutes = Number(
        booked.find((b) => b.resource_id === resource.id)?.minutes ?? 0,
      );
      byResource.push({
        resourceId: resource.id,
        name: resource.name,
        bookedCapacityMinutes: bookedMinutes,
        availableCapacityMinutes: capacityMinutes,
        scheduledUtilisationPercent: capacityMinutes
          ? Math.round((bookedMinutes / capacityMinutes) * 10000) / 100
          : null,
      });
    }
    return {
      from: input.from,
      to: input.to,
      byStatus,
      byResource,
      totalBookings: byStatus.reduce(
        (sum: number, row: { count: number }) => sum + row.count,
        0,
      ),
      utilisationBasis:
        'Confirmed, completed and no-show reserved quantity-minutes divided by current schedule capacity-minutes; historical schedule edits may produce values above 100%.',
    };
  }
}
