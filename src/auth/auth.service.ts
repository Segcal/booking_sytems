import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  EmailVerificationService,
  PasswordHasher,
  TokenService,
} from '@nestjs/authentication';
import { randomUUID } from 'node:crypto';
import { ApiError } from '../common/api-error';
import { userView, type AuthUser, type UserRow } from '../database/models';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  constructor(
    private readonly db: DataSource,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly verification: EmailVerificationService,
  ) {}

  async register(input: { name: string; email: string; password: string }) {
    const hash = await this.hasher.hash(input.password);
    let user: UserRow;
    try {
      const rows: UserRow[] = await this.db.query(
        'INSERT INTO users(id,name,email,password_hash) VALUES($1,$2,$3,$4) RETURNING *',
        [randomUUID(), input.name, input.email, hash],
      );
      user = rows[0];
    } catch (error) {
      if (
        (error as { code?: string }).code === '23505' ||
        (error as { driverError?: { code: string } }).driverError?.code ===
          '23505'
      ) {
        throw new ApiError(
          409,
          'EMAIL_IN_USE',
          'An account already uses this email',
        );
      }
      throw error;
    }
    try {
      await this.verification.send(user);
    } catch {
      this.logger.error(
        'Verification delivery failed; the user can request a new link',
      );
    }
    return {
      user: userView(user),
      ...(await this.tokens.issue(user.id, {
        method: 'password',
        claims: { ver: user.token_version },
      })),
    };
  }
  async login(input: { email: string; password: string }) {
    const rows: UserRow[] = await this.db.query(
      'SELECT * FROM users WHERE email=$1',
      [input.email],
    );
    const user = rows[0];
    const valid = await this.hasher.verify(input.password, user?.password_hash);
    if (!valid || !user?.active)
      throw new ApiError(
        401,
        'INVALID_CREDENTIALS',
        'Invalid email or password',
      );
    return {
      user: userView(user),
      ...(await this.tokens.issue(user.id, {
        method: 'password',
        claims: { ver: user.token_version },
      })),
    };
  }
  async me(user: AuthUser) {
    const memberships = await this.db.query(
      `SELECT o.id, o.name, o.slug, o.timezone, m.role
      FROM memberships m JOIN organisations o ON o.id=m.organisation_id WHERE m.user_id=$1 ORDER BY o.name`,
      [user.id],
    );
    return { ...user, memberships };
  }
}
