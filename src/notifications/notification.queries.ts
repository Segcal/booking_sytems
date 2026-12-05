import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AccessService } from '../organisations/access.service';
import { pageResult } from '../common/schemas';

@Injectable()
export class NotificationQueries {
  constructor(
    private readonly db: DataSource,
    private readonly access: AccessService,
  ) {}
  async list(
    userId: string,
    page: { limit: number; after?: string },
    orgId?: string,
  ) {
    if (orgId) await this.access.manager(userId, orgId);
    const rows = await this.db.query(
      `SELECT n.id,n.booking_id AS "bookingId",n.event_type AS "eventType",n.status,n.attempts,n.sent_at AS "sentAt",n.failure_reason AS "failureReason",n.created_at AS "createdAt"
      FROM notifications n WHERE ${orgId ? 'n.organisation_id=$1' : 'n.user_id=$1'} AND ($2::uuid IS NULL OR n.id>$2) ORDER BY n.id LIMIT $3`,
      [orgId ?? userId, page.after ?? null, page.limit + 1],
    );
    return pageResult(rows, page.limit);
  }
  async preferences(userId: string) {
    const rows = await this.db.query(
      'SELECT reminders FROM notification_preferences WHERE user_id=$1',
      [userId],
    );
    return rows[0] ?? { reminders: true };
  }
  async updatePreferences(userId: string, reminders: boolean) {
    await this.db.query(
      'INSERT INTO notification_preferences(user_id,reminders) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET reminders=excluded.reminders',
      [userId, reminders],
    );
    return { reminders };
  }
}
