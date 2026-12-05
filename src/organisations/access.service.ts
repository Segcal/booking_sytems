import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { ApiError } from '../common/api-error';
import type { Role } from '../database/models';

@Injectable()
export class AccessService {
  constructor(private readonly db: DataSource) {}
  async optionalMembership(
    userId: string,
    orgId: string,
    manager: EntityManager = this.db.manager,
  ): Promise<Role | null> {
    const rows: { role: Role }[] = await manager.query(
      `SELECT role FROM memberships WHERE organisation_id=$1 AND user_id=$2
      UNION ALL SELECT 'MANAGER' AS role FROM support_grants g JOIN users u ON u.id=g.user_id
      WHERE g.organisation_id=$1 AND g.user_id=$2 AND g.expires_at>clock_timestamp() AND u.active AND u.platform_admin`,
      [orgId, userId],
    );
    return (
      rows.find((r) => r.role === 'MANAGER')?.role ?? rows[0]?.role ?? null
    );
  }
  async membership(
    userId: string,
    orgId: string,
    manager: EntityManager = this.db.manager,
  ): Promise<Role> {
    const role = await this.optionalMembership(userId, orgId, manager);
    if (!role) throw new ApiError(404, 'NOT_FOUND', 'Organisation not found');
    return role;
  }
  async manager(
    userId: string,
    orgId: string,
    tx: EntityManager = this.db.manager,
  ) {
    if ((await this.membership(userId, orgId, tx)) !== 'MANAGER')
      throw new ApiError(403, 'FORBIDDEN', 'Manager permission is required');
  }
  async canResource(
    userId: string,
    orgId: string,
    resourceId: string,
    tx: EntityManager = this.db.manager,
  ) {
    const role = await this.optionalMembership(userId, orgId, tx);
    if (role === 'MANAGER') return true;
    if (!role) return false;
    const rows = await tx.query(
      'SELECT 1 FROM resource_assignments WHERE resource_id=$1 AND organisation_id=$2 AND user_id=$3',
      [resourceId, orgId, userId],
    );
    return rows.length > 0;
  }
  async resource(
    userId: string,
    orgId: string,
    resourceId: string,
    tx: EntityManager = this.db.manager,
  ) {
    if (!(await this.canResource(userId, orgId, resourceId, tx)))
      throw new ApiError(404, 'NOT_FOUND', 'Resource not found');
  }
}
