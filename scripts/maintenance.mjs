import 'reflect-metadata';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
const require = createRequire(import.meta.url);
const db = require('../dist/database/data-source.js').default;
try {
  await db.initialize();
  const resources = await db.query(
    `SELECT DISTINCT resource_id FROM bookings WHERE status='HELD' AND hold_expires_at<=clock_timestamp() LIMIT 200`,
  );
  let expired = 0;
  for (const { resource_id: resourceId } of resources) {
    expired += await db.transaction(async (tx) => {
      const locked = await tx.query(
        'SELECT id FROM resources WHERE id=$1 FOR UPDATE SKIP LOCKED',
        [resourceId],
      );
      if (!locked.length) return 0;
      const result = await tx.query(
        `UPDATE bookings SET status='EXPIRED',blocks_capacity=false,version=version+1,updated_at=now()
        WHERE resource_id=$1 AND status='HELD' AND hold_expires_at<=clock_timestamp() RETURNING id,organisation_id`,
        [resourceId],
      );
      for (const booking of result[0])
        await tx.query(
          `INSERT INTO audit_events(id,organisation_id,booking_id,action,target_id,data)
        VALUES($1,$2,$3,'booking.expired',$3,'{"source":"maintenance"}')`,
          [randomUUID(), booking.organisation_id, booking.id],
        );
      return result[0].length;
    });
  }
  await db.query(`DELETE FROM auth_records WHERE
    (kind!='refresh' AND expires_at<clock_timestamp()) OR
    (kind='refresh' AND (data->>'familyExpiresAt')::timestamptz<clock_timestamp())`);
  await db.query(
    `DELETE FROM revoked_token_families f WHERE f.revoked_at<clock_timestamp()-interval '31 days' AND NOT EXISTS(SELECT 1 FROM auth_records a WHERE a.family_id=f.id)`,
  );
  await db.query(
    `DELETE FROM rate_limits WHERE expires_at<clock_timestamp() AND (blocked_until IS NULL OR blocked_until<clock_timestamp())`,
  );
  await db.query(
    'DELETE FROM support_grants WHERE expires_at<clock_timestamp()',
  );
  console.log(`Maintenance completed; ${expired} holds expired and audited.`);
} finally {
  if (db.isInitialized) await db.destroy();
}
