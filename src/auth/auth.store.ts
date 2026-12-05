import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  AuthenticationStorage,
  type EmailTokenPurpose,
  type EmailTokenRecord,
  type EmailTokenStore,
  type RefreshTokenRecord,
  type RefreshTokenStore,
  type SessionRecord,
  type SessionStore,
} from '@nestjs/authentication';

function revive<T>(data: Record<string, unknown>): T {
  const value = { ...data };
  for (const field of [
    'createdAt',
    'expiresAt',
    'familyExpiresAt',
    'usedAt',
    'lastActiveAt',
  ]) {
    if (typeof value[field] === 'string') value[field] = new Date(value[field]);
  }
  return value as T;
}

@Injectable()
export class AuthStore
  implements RefreshTokenStore, EmailTokenStore, SessionStore
{
  constructor(
    private readonly db: DataSource,
    storage: AuthenticationStorage,
  ) {
    storage.registerSource({
      refreshTokens: this,
      emailTokens: this,
      sessions: this,
    });
  }

  private async save(
    kind: string,
    record: { id: string; userId: string; expiresAt: Date; familyId?: string },
  ) {
    await this.db.query(
      `INSERT INTO auth_records(kind,id,user_id,family_id,expires_at,data) VALUES($1,$2,$3,$4,$5,$6)`,
      [
        kind,
        record.id,
        record.userId,
        record.familyId ?? null,
        record.expiresAt,
        JSON.stringify(record),
      ],
    );
  }
  private async get<T>(kind: string, id: string): Promise<T | undefined> {
    const rows: { data: Record<string, unknown>; used_at: Date | null }[] =
      await this.db.query(
        'SELECT data, used_at FROM auth_records WHERE kind=$1 AND id=$2',
        [kind, id],
      );
    if (!rows[0]) return undefined;
    return revive<T>({
      ...rows[0].data,
      ...(rows[0].used_at ? { usedAt: rows[0].used_at } : {}),
    });
  }
  getRefreshToken(id: string) {
    return this.get<RefreshTokenRecord>('refresh', id);
  }
  async saveRefreshToken(record: RefreshTokenRecord) {
    await this.save('refresh', record);
    await this.db.query(
      `DELETE FROM auth_records WHERE kind='refresh' AND (data->>'familyExpiresAt')::timestamptz <= $1`,
      [record.createdAt],
    );
  }
  async markRefreshTokenUsed(id: string, at: Date) {
    const rows = await this.db.query(
      `UPDATE auth_records SET used_at=$2 WHERE kind='refresh' AND id=$1 AND used_at IS NULL RETURNING id`,
      [id, at],
    );
    return rows[0].length > 0;
  }
  async revokeRefreshTokenFamily(id: string) {
    await this.db.query(
      'INSERT INTO revoked_token_families(id) VALUES($1) ON CONFLICT DO NOTHING',
      [id],
    );
  }
  async isRefreshTokenFamilyRevoked(id: string) {
    const rows = await this.db.query(
      'SELECT id FROM revoked_token_families WHERE id=$1',
      [id],
    );
    return rows.length > 0;
  }
  async revokeUserRefreshTokens(userId: string) {
    await this.db.query(
      `INSERT INTO revoked_token_families(id) SELECT DISTINCT family_id FROM auth_records
      WHERE user_id=$1 AND kind='refresh' AND family_id IS NOT NULL ON CONFLICT DO NOTHING`,
      [userId],
    );
  }
  async saveEmailToken(record: EmailTokenRecord) {
    await this.save(record.purpose, record);
    await this.db.query(
      `DELETE FROM auth_records WHERE kind IN ('password-reset','email-verification') AND expires_at <= $1`,
      [record.createdAt],
    );
    await this.db
      .query(`DELETE FROM auth_records WHERE (kind,id) IN (SELECT kind,id FROM auth_records
      WHERE kind IN ('password-reset','email-verification') ORDER BY expires_at DESC OFFSET 10000)`);
  }
  async consumeEmailToken(id: string, purpose: EmailTokenPurpose) {
    const result = await this.db.query(
      'DELETE FROM auth_records WHERE kind=$1 AND id=$2 RETURNING data',
      [purpose, id],
    );
    return result[0][0]
      ? revive<EmailTokenRecord>(result[0][0].data)
      : undefined;
  }
  async deleteUserEmailTokens(userId: string, purpose: EmailTokenPurpose) {
    await this.db.query(
      'DELETE FROM auth_records WHERE user_id=$1 AND kind=$2',
      [userId, purpose],
    );
  }
  getSession(id: string) {
    return this.get<SessionRecord>('session', id);
  }
  async createSession(record: SessionRecord) {
    await this.save('session', record);
  }
  async touchSession(id: string, at: Date) {
    await this.db.query(
      `UPDATE auth_records SET data=jsonb_set(data,'{lastActiveAt}',to_jsonb($2::text))
      WHERE kind='session' AND id=$1 AND (data->>'lastActiveAt')::timestamptz < $2::timestamptz`,
      [id, at.toISOString()],
    );
  }
  async deleteSession(id: string) {
    const result = await this.db.query(
      `DELETE FROM auth_records WHERE kind='session' AND id=$1 RETURNING id`,
      [id],
    );
    return result[0].length > 0;
  }
  async listUserSessions(userId: string) {
    const rows: { data: Record<string, unknown> }[] = await this.db.query(
      `SELECT data FROM auth_records WHERE kind='session' AND user_id=$1`,
      [userId],
    );
    return rows.map((r) => revive<SessionRecord>(r.data));
  }
  async deleteUserSessions(userId: string) {
    await this.db.query(
      `DELETE FROM auth_records WHERE kind='session' AND user_id=$1`,
      [userId],
    );
  }
}
