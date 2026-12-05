import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { ApiError } from '../common/api-error';
import { audit } from '../common/audit';
import { pageResult } from '../common/schemas';

@Injectable()
export class AdminService {
  constructor(private readonly db: DataSource) {}
  async users(page: { limit: number; after?: string }) {
    const rows = await this.db.query(
      `SELECT id,name,email,active,email_verified AS "emailVerified",platform_admin AS "platformAdmin" FROM users WHERE ($1::uuid IS NULL OR id>$1) ORDER BY id LIMIT $2`,
      [page.after ?? null, page.limit + 1],
    );
    return pageResult(rows, page.limit);
  }
  async organisations(page: { limit: number; after?: string }) {
    const rows = await this.db.query(
      'SELECT id,name,slug,timezone FROM organisations WHERE ($1::uuid IS NULL OR id>$1) ORDER BY id LIMIT $2',
      [page.after ?? null, page.limit + 1],
    );
    return pageResult(rows, page.limit);
  }
  async audit(page: { limit: number; after?: string }) {
    const rows = await this.db.query(
      'SELECT id,actor_id AS "actorId",action,target_id AS "targetId",data,created_at AS "createdAt" FROM platform_audit_events WHERE ($1::uuid IS NULL OR id>$1) ORDER BY id LIMIT $2',
      [page.after ?? null, page.limit + 1],
    );
    return pageResult(rows, page.limit);
  }
  async grant(userId: string, orgId: string, reason: string) {
    return this.db.transaction(async (tx) => {
      if (
        !(
          await tx.query('SELECT id FROM organisations WHERE id=$1', [orgId])
        )[0]
      )
        throw new ApiError(404, 'NOT_FOUND', 'Organisation not found');
      const result = await tx.query(
        `INSERT INTO support_grants(organisation_id,user_id,reason,expires_at) VALUES($1,$2,$3,clock_timestamp()+interval '30 minutes')
        ON CONFLICT(organisation_id,user_id) DO UPDATE SET reason=excluded.reason,expires_at=excluded.expires_at RETURNING expires_at AS "expiresAt"`,
        [orgId, userId, reason],
      );
      await audit(tx, orgId, userId, 'support.access.granted', orgId, {
        reason,
        expiresAt: result[0].expiresAt,
      });
      await tx.query(
        `INSERT INTO platform_audit_events(id,actor_id,action,target_id,data) VALUES($1,$2,'support.access.granted',$3,$4)`,
        [randomUUID(), userId, orgId, JSON.stringify({ reason })],
      );
      return { organisationId: orgId, expiresAt: result[0].expiresAt };
    });
  }
  async status(actor: string, userId: string, active: boolean, reason: string) {
    if (actor === userId)
      throw new ApiError(
        409,
        'BOOKING_POLICY_VIOLATION',
        'Use another platform administrator to change your account status',
      );
    return this.db.transaction(async (tx) => {
      // Lock organisations first, in a stable order, matching membership changes.
      await tx.query(
        `SELECT id FROM organisations WHERE id IN (SELECT organisation_id FROM memberships WHERE user_id=$1 AND role='MANAGER') ORDER BY id FOR UPDATE`,
        [userId],
      );
      if (!active) {
        const last = await tx.query(
          `SELECT m.organisation_id FROM memberships m WHERE m.user_id=$1 AND m.role='MANAGER'
          AND NOT EXISTS(SELECT 1 FROM memberships other JOIN users u ON u.id=other.user_id WHERE other.organisation_id=m.organisation_id AND other.role='MANAGER' AND other.user_id!=$1 AND u.active) LIMIT 1`,
          [userId],
        );
        if (last[0])
          throw new ApiError(
            409,
            'LAST_MANAGER',
            'Transfer organisation management before deactivating this account',
          );
      }
      const rows = await tx.query(
        'UPDATE users SET active=$2,token_version=token_version+1 WHERE id=$1 RETURNING id,active',
        [userId, active],
      );
      if (!rows[0].length)
        throw new ApiError(404, 'NOT_FOUND', 'User not found');
      await tx.query(
        `INSERT INTO revoked_token_families(id) SELECT DISTINCT family_id FROM auth_records WHERE user_id=$1 AND kind='refresh' ON CONFLICT DO NOTHING`,
        [userId],
      );
      await tx.query(
        `INSERT INTO platform_audit_events(id,actor_id,action,target_id,data) VALUES($1,$2,'user.status.updated',$3,$4)`,
        [randomUUID(), actor, userId, JSON.stringify({ active, reason })],
      );
      return rows[0][0];
    });
  }
}
