import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { ApiError } from '../common/api-error';
import { audit } from '../common/audit';
import { pageResult } from '../common/schemas';
import {
  resourceView,
  type BookingRow,
  type ResourceRow,
} from '../database/models';
import { AccessService } from '../organisations/access.service';
import { SchedulingRepository } from '../scheduling/scheduling.repository';
import {
  blockingIntervals,
  generateSlots,
  peakQuantity,
} from '../scheduling/scheduling.engine';
import {
  availabilityQuery,
  block,
  createResource,
  exception,
  resourceColumns,
  resourceQuery,
  rules,
  updateResource,
} from './resources.schemas';

@Injectable()
export class ResourcesService {
  constructor(
    private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly schedules: SchedulingRepository,
  ) {}

  async get(
    id: string,
    orgId?: string,
    tx: EntityManager = this.db.manager,
    lock = false,
  ) {
    const rows: ResourceRow[] = await tx.query(
      `SELECT * FROM resources WHERE id=$1 ${orgId ? 'AND organisation_id=$2' : ''} ${lock ? 'FOR UPDATE' : ''}`,
      orgId ? [id, orgId] : [id],
    );
    if (!rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Resource not found');
    return rows[0];
  }
  async list(
    userId: string,
    orgId: string,
    query: z.infer<typeof resourceQuery>,
  ) {
    const role = await this.access.membership(userId, orgId);
    const rows: ResourceRow[] = await this.db.query(
      `SELECT r.* FROM resources r WHERE r.organisation_id=$1
      AND ($2::uuid IS NULL OR r.id>$2) AND ($3::boolean IS NULL OR r.active=$3)
      AND ($4::boolean OR EXISTS(SELECT 1 FROM resource_assignments a WHERE a.resource_id=r.id AND a.user_id=$5))
      ORDER BY r.id LIMIT $6`,
      [
        orgId,
        query.after ?? null,
        query.active ?? null,
        role === 'MANAGER',
        userId,
        query.limit + 1,
      ],
    );
    return pageResult(rows.map(resourceView), query.limit);
  }
  async detail(userId: string, orgId: string, id: string) {
    await this.access.resource(userId, orgId, id);
    return resourceView(await this.get(id, orgId));
  }
  async publicDetail(id: string) {
    const resource = await this.get(id);
    if (!resource.public || !resource.active)
      throw new ApiError(404, 'NOT_FOUND', 'Resource not found');
    return resourceView(resource);
  }
  async publicList(slug: string, query: z.infer<typeof resourceQuery>) {
    const rows: ResourceRow[] = await this.db.query(
      `SELECT r.* FROM resources r JOIN organisations o ON o.id=r.organisation_id
      WHERE o.slug=$1 AND r.active AND r.public AND ($2::uuid IS NULL OR r.id>$2) ORDER BY r.id LIMIT $3`,
      [slug, query.after ?? null, query.limit + 1],
    );
    return pageResult(rows.map(resourceView), query.limit);
  }
  async create(
    userId: string,
    orgId: string,
    input: z.infer<typeof createResource>,
  ) {
    return this.db.transaction(async (tx) => {
      await this.access.manager(userId, orgId, tx);
      const entries = Object.entries(input),
        id = randomUUID();
      const columns = entries.map(([key]) => resourceColumns[key]);
      const rows: ResourceRow[] = await tx.query(
        `INSERT INTO resources(id,organisation_id,${columns.join(',')}) VALUES($1,$2,${entries.map((_, i) => `$${i + 3}`).join(',')}) RETURNING *`,
        [id, orgId, ...entries.map(([, value]) => value)],
      );
      await audit(tx, orgId, userId, 'resource.created', id);
      return resourceView(rows[0]);
    });
  }
  async update(
    userId: string,
    orgId: string,
    id: string,
    input: z.infer<typeof updateResource>,
  ) {
    return this.db.transaction(async (tx) => {
      await this.access.manager(userId, orgId, tx);
      const old = await this.get(id, orgId, tx, true);
      const min = input.minDurationMinutes ?? old.min_duration_minutes,
        max = input.maxDurationMinutes ?? old.max_duration_minutes;
      if (min > max)
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          'Maximum duration must be at least minimum duration',
        );
      const now = (await tx.query('SELECT clock_timestamp() AS now'))[0]
        .now as Date;
      const upcoming: BookingRow[] = await tx.query(
        'SELECT * FROM bookings WHERE resource_id=$1 AND blocks_capacity AND effective_end>$2',
        [id, now],
      );
      if (
        input.capacity !== undefined &&
        peakQuantity(blockingIntervals(upcoming, now.getTime())) >
          input.capacity
      ) {
        throw new ApiError(
          409,
          'EXISTING_BOOKINGS_AFFECTED',
          'Capacity is below existing reserved quantities',
        );
      }
      const entries = Object.entries(input);
      const result = await tx.query(
        `UPDATE resources SET ${entries.map(([key], i) => `${resourceColumns[key]}=$${i + 2}`).join(',')},updated_at=now() WHERE id=$1 RETURNING *`,
        [id, ...entries.map(([, value]) => value)],
      );
      await audit(tx, orgId, userId, 'resource.updated', id, {
        changes: input,
      });
      return {
        ...resourceView(result[0][0]),
        existingBookingsPreserved: upcoming.length,
      };
    });
  }
  async availability(
    id: string,
    input: z.infer<typeof availabilityQuery>,
    userId?: string,
    orgId?: string,
  ) {
    if (orgId && userId) await this.access.resource(userId, orgId, id);
    const resource = await this.get(id, orgId);
    if (!orgId && (!resource.public || !resource.active))
      throw new ApiError(404, 'NOT_FOUND', 'Resource not found');
    if (
      input.durationMinutes < resource.min_duration_minutes ||
      input.durationMinutes > resource.max_duration_minutes
    )
      throw new ApiError(
        400,
        'INVALID_DURATION',
        'Duration is outside the resource limits',
      );
    const start = DateTime.fromISO(input.date, {
      zone: resource.timezone,
    }).minus({ days: 1 });
    const end = start.plus({ days: input.days + 3 });
    const data = await this.schedules.load(
      id,
      start.toJSDate(),
      end.toJSDate(),
    );
    const now = (await this.db.query('SELECT clock_timestamp() AS now'))[0]
      .now as Date;
    return {
      resourceId: id,
      timezone: resource.timezone,
      advisory: true,
      slots: generateSlots(
        resource,
        data,
        input.date,
        input.days,
        input.durationMinutes,
        input.quantity,
        now.getTime(),
      ),
    };
  }
  async schedule(userId: string, orgId: string, id: string) {
    await this.access.resource(userId, orgId, id);
    await this.get(id, orgId);
    return this.schedules
      .load(id, new Date(), new Date(Date.now() + 366 * 86400000))
      .then((d) => ({
        rules: d.rules,
        exceptions: d.exceptions,
        blocks: d.blocks,
      }));
  }
  async replaceRules(
    userId: string,
    orgId: string,
    id: string,
    input: z.infer<typeof rules>,
  ) {
    return this.db.transaction(async (tx) => {
      await this.access.manager(userId, orgId, tx);
      await this.get(id, orgId, tx, true);
      await tx.query('DELETE FROM availability_rules WHERE resource_id=$1', [
        id,
      ]);
      for (const r of input.rules)
        await tx.query(
          'INSERT INTO availability_rules(id,resource_id,weekday,start_minute,end_minute) VALUES($1,$2,$3,$4,$5)',
          [randomUUID(), id, r.weekday, r.startMinute, r.endMinute],
        );
      await audit(tx, orgId, userId, 'availability.rules.replaced', id, input);
      const rows = await tx.query(
        `SELECT count(*)::int AS count FROM bookings WHERE resource_id=$1 AND blocks_capacity AND end_at>now() AND (status!='HELD' OR hold_expires_at>now())`,
        [id],
      );
      return { rules: input.rules, existingBookingsPreserved: rows[0].count };
    });
  }
  async exception(
    userId: string,
    orgId: string,
    id: string,
    input: z.infer<typeof exception>,
  ) {
    return this.db.transaction(async (tx) => {
      await this.access.manager(userId, orgId, tx);
      await this.get(id, orgId, tx, true);
      await tx.query(
        `INSERT INTO availability_exceptions(id,resource_id,local_date,kind,intervals,reason) VALUES($1,$2,$3,$4,$5,$6)
        ON CONFLICT(resource_id,local_date) DO UPDATE SET kind=excluded.kind,intervals=excluded.intervals,reason=excluded.reason`,
        [
          randomUUID(),
          id,
          input.date,
          input.kind,
          JSON.stringify(input.intervals),
          input.reason,
        ],
      );
      await audit(
        tx,
        orgId,
        userId,
        'availability.exception.updated',
        id,
        input,
      );
      return {
        ...input,
        message:
          'Existing reservations remain valid; this rule applies to new booking writes',
      };
    });
  }
  async block(
    userId: string,
    orgId: string,
    id: string,
    input: z.infer<typeof block>,
  ) {
    return this.db.transaction(async (tx) => {
      await this.access.manager(userId, orgId, tx);
      await this.get(id, orgId, tx, true);
      const rows = await tx.query(
        `SELECT 1 FROM bookings WHERE resource_id=$1 AND blocks_capacity AND effective_start<$3 AND effective_end>$2 AND (status!='HELD' OR hold_expires_at>clock_timestamp()) LIMIT 1`,
        [id, input.startAt, input.endAt],
      );
      if (rows.length)
        throw new ApiError(
          409,
          'EXISTING_BOOKINGS_AFFECTED',
          'This block overlaps an existing reservation',
        );
      const blockId = randomUUID();
      await tx.query(
        'INSERT INTO resource_blocks(id,resource_id,start_at,end_at,reason) VALUES($1,$2,$3,$4,$5)',
        [blockId, id, input.startAt, input.endAt, input.reason],
      );
      await audit(
        tx,
        orgId,
        userId,
        'availability.block.created',
        blockId,
        input,
      );
      return { id: blockId, ...input };
    });
  }
  async removeScheduleItem(
    userId: string,
    orgId: string,
    id: string,
    itemId: string,
    kind: 'exception' | 'block',
  ) {
    return this.db.transaction(async (tx) => {
      await this.access.manager(userId, orgId, tx);
      await this.get(id, orgId, tx, true);
      const table =
        kind === 'exception' ? 'availability_exceptions' : 'resource_blocks';
      const result = await tx.query(
        `DELETE FROM ${table} WHERE id=$1 AND resource_id=$2 RETURNING id`,
        [itemId, id],
      );
      if (!result[0].length)
        throw new ApiError(404, 'NOT_FOUND', 'Schedule entry not found');
      await audit(tx, orgId, userId, `availability.${kind}.deleted`, itemId);
    });
  }
  async assign(
    userId: string,
    orgId: string,
    resourceId: string,
    staffId: string,
    remove = false,
  ) {
    return this.db.transaction(async (tx) => {
      await this.access.manager(userId, orgId, tx);
      await this.get(resourceId, orgId, tx, true);
      await this.access.membership(staffId, orgId, tx);
      if (remove)
        await tx.query(
          'DELETE FROM resource_assignments WHERE resource_id=$1 AND user_id=$2',
          [resourceId, staffId],
        );
      else
        await tx.query(
          'INSERT INTO resource_assignments(resource_id,organisation_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
          [resourceId, orgId, staffId],
        );
      await audit(
        tx,
        orgId,
        userId,
        remove ? 'resource.staff.removed' : 'resource.staff.assigned',
        resourceId,
        { userId: staffId },
      );
      return { resourceId, userId: staffId, assigned: !remove };
    });
  }
}
