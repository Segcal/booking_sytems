import 'reflect-metadata';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
const require = createRequire(import.meta.url);
const email = process.argv[2]?.trim().toLowerCase();
if (!email)
  throw new Error('Usage: npm run admin:grant -- registered-email@example.com');
const db = require('../dist/database/data-source.js').default;
try {
  await db.initialize();
  await db.transaction(async (tx) => {
    const result = await tx.query(
      'UPDATE users SET platform_admin=true WHERE email=$1 AND active RETURNING id',
      [email],
    );
    if (!result[0].length)
      throw new Error('No active account matches that email');
    await tx.query(
      `INSERT INTO platform_audit_events(id,action,target_id,data) VALUES($1,'platform.admin.granted',$2,$3)`,
      [
        randomUUID(),
        result[0][0].id,
        JSON.stringify({ source: 'operator CLI' }),
      ],
    );
  });
  console.log('Platform administrator access granted.');
} finally {
  if (db.isInitialized) await db.destroy();
}
