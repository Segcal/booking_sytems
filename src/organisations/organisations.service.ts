import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../common/api-error';
import { audit } from '../common/audit';
import { pageResult } from '../common/schemas';
import { AccessService } from './access.service';
import {
  createOrganisation,
  updateOrganisation,
  member,
  memberUpdate,
  orgPage,
} from './organisations.schemas';

@Injectable()
export class OrganisationsService {
  constructor(
    private readonly db: DataSource,
    private readonly access: AccessService,
  ) {}
  async create(userId: string, input: z.infer<typeof createOrganisation>) {
    try {
      return await this.db.transaction(async (tx) => {
        const id = randomUUID();
        const rows = await tx.query(
          'INSERT INTO organisations(id,name,slug,timezone) VALUES($1,$2,$3,$4) RETURNING id,name,slug,timezone',
          [id, input.name, input.slug, input.timezone],
        );
        await tx.query(
          `INSERT INTO memberships(organisation_id,user_id,role) VALUES($1,$2,'MANAGER')`,
          [id, userId],
        );
        await audit(tx, id, userId, 'organisation.created', id);
        return rows[0];
      });
    } catch (error) {
      if (
        (error as { driverError?: { code: string } }).driverError?.code ===
        '23505'
      )
        throw new ApiError(
          409,
          'SLUG_IN_USE',
          'This organisation slug is already in use',
        );
      throw error;
    }
  }
  async list(userId: string) {
    return {
      data: await this.db.query(
        'SELECT o.id,o.name,o.slug,o.timezone,m.role FROM organisations o JOIN memberships m ON m.organisation_id=o.id WHERE m.user_id=$1 ORDER BY o.name',
        [userId],
      ),
    };
  }
  async update(
    userId: string,
    orgId: string,
    input: z.infer<typeof updateOrganisation>,
  ) {
    return this.db.transaction(async (tx) => {
      await this.access.manager(userId, orgId, tx);
      const rows = await tx.query(
        'UPDATE organisations SET name=coalesce($2,name),timezone=coalesce($3,timezone) WHERE id=$1 RETURNING id,name,slug,timezone',
        [orgId, input.name ?? null, input.timezone ?? null],
      );
      await audit(tx, orgId, userId, 'organisation.updated', orgId, input);
      return rows[0][0];
    });
  }
  async members(userId: string, orgId: string, query: z.infer<typeof orgPage>) {
    await this.access.manager(userId, orgId);
    const rows = await this.db.query(
      `SELECT u.id,u.name,u.email,m.role FROM memberships m JOIN users u ON u.id=m.user_id
      WHERE m.organisation_id=$1 AND ($2::uuid IS NULL OR u.id>$2) ORDER BY u.id LIMIT $3`,
      [orgId, query.after ?? null, query.limit + 1],
    );
    return pageResult(rows, query.limit);
  }
  async addMember(
    userId: string,
    orgId: string,
    input: z.infer<typeof member>,
  ) {
    return this.db.transaction(async (tx) => {
      await tx.query('SELECT id FROM organisations WHERE id=$1 FOR UPDATE', [
        orgId,
      ]);
      await this.access.manager(userId, orgId, tx);
      const users = await tx.query(
        'SELECT id,name,email FROM users WHERE email=$1 AND active=true',
        [input.email],
      );
      if (!users[0])
        throw new ApiError(
          404,
          'NOT_FOUND',
          'The user must register before being added to the team',
        );
      const rows = await tx.query(
        'INSERT INTO memberships(organisation_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING user_id',
        [orgId, users[0].id, input.role],
      );
      if (!rows.length)
        throw new ApiError(
          409,
          'ALREADY_MEMBER',
          'The user is already a member',
        );
      await audit(tx, orgId, userId, 'member.added', users[0].id, {
        role: input.role,
      });
      return { ...users[0], role: input.role };
    });
  }
  async changeMember(
    userId: string,
    orgId: string,
    targetId: string,
    input: z.infer<typeof memberUpdate> | null,
  ) {
    return this.db.transaction(async (tx) => {
      await tx.query('SELECT id FROM organisations WHERE id=$1 FOR UPDATE', [
        orgId,
      ]);
      await this.access.manager(userId, orgId, tx);
      const rows = await tx.query(
        'SELECT role FROM memberships WHERE organisation_id=$1 AND user_id=$2 FOR UPDATE',
        [orgId, targetId],
      );
      if (!rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Member not found');
      if (rows[0].role === 'MANAGER' && (!input || input.role !== 'MANAGER')) {
        const managers = await tx.query(
          `SELECT count(*)::int AS count FROM memberships WHERE organisation_id=$1 AND role='MANAGER'`,
          [orgId],
        );
        if (managers[0].count <= 1)
          throw new ApiError(
            409,
            'LAST_MANAGER',
            'The organisation must retain a manager',
          );
      }
      if (input)
        await tx.query(
          'UPDATE memberships SET role=$3 WHERE organisation_id=$1 AND user_id=$2',
          [orgId, targetId, input.role],
        );
      else
        await tx.query(
          'DELETE FROM memberships WHERE organisation_id=$1 AND user_id=$2',
          [orgId, targetId],
        );
      await audit(
        tx,
        orgId,
        userId,
        input ? 'member.role.updated' : 'member.removed',
        targetId,
        input ?? {},
      );
      return { userId: targetId, role: input?.role ?? null };
    });
  }
  async auditLog(
    userId: string,
    orgId: string,
    query: z.infer<typeof orgPage>,
  ) {
    await this.access.manager(userId, orgId);
    const rows = await this.db.query(
      `SELECT id,actor_id AS "actorId",action,target_id AS "targetId",booking_id AS "bookingId",data,created_at AS "createdAt"
      FROM audit_events WHERE organisation_id=$1 AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT $3`,
      [orgId, query.after ?? null, query.limit + 1],
    );
    return pageResult(rows, query.limit);
  }
}
