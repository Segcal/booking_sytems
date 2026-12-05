import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type {
  BlockRow,
  BookingRow,
  ExceptionRow,
  RuleRow,
} from '../database/models';
import type { ScheduleData } from './scheduling.engine';

@Injectable()
export class SchedulingRepository {
  constructor(private readonly db: DataSource) {}
  async load(
    resourceId: string,
    from: Date,
    to: Date,
    tx: EntityManager = this.db.manager,
  ): Promise<ScheduleData> {
    return (await this.loadMany([resourceId], from, to, tx)).get(resourceId)!;
  }
  async loadMany(
    resourceIds: string[],
    from: Date,
    to: Date,
    tx: EntityManager = this.db.manager,
  ): Promise<Map<string, ScheduleData>> {
    const rules: RuleRow[] = await tx.query(
      'SELECT * FROM availability_rules WHERE resource_id=ANY($1::uuid[])',
      [resourceIds],
    );
    const exceptions: ExceptionRow[] = await tx.query(
      'SELECT id,resource_id,local_date::text,kind,intervals,reason FROM availability_exceptions WHERE resource_id=ANY($1::uuid[]) AND local_date BETWEEN ($2::timestamptz::date-2) AND ($3::timestamptz::date+2)',
      [resourceIds, from, to],
    );
    const blocks: BlockRow[] = await tx.query(
      'SELECT * FROM resource_blocks WHERE resource_id=ANY($1::uuid[]) AND start_at<$3 AND end_at>$2',
      [resourceIds, from, to],
    );
    const bookings: BookingRow[] = await tx.query(
      'SELECT * FROM bookings WHERE resource_id=ANY($1::uuid[]) AND blocks_capacity AND effective_start<$3 AND effective_end>$2',
      [resourceIds, from, to],
    );
    const result = new Map<string, ScheduleData>(
      resourceIds.map((id) => [
        id,
        { rules: [], exceptions: [], blocks: [], bookings: [] },
      ]),
    );
    for (const row of rules) result.get(row.resource_id)!.rules.push(row);
    for (const row of exceptions)
      result.get(row.resource_id)!.exceptions.push(row);
    for (const row of blocks) result.get(row.resource_id)!.blocks.push(row);
    for (const row of bookings) result.get(row.resource_id)!.bookings.push(row);
    return result;
  }
}
