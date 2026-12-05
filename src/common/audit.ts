import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';

export async function audit(
  tx: EntityManager,
  orgId: string,
  actorId: string | null,
  action: string,
  targetId: string,
  data: Record<string, unknown> = {},
  bookingId: string | null = null,
) {
  await tx.query(
    `INSERT INTO audit_events(id,organisation_id,actor_id,action,target_id,data,booking_id) VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [
      randomUUID(),
      orgId,
      actorId,
      action,
      targetId,
      JSON.stringify(data),
      bookingId,
    ],
  );
}
