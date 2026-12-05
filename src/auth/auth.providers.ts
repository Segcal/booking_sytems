import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  EmailVerificationHandler,
  JwtBearerProvider,
  PasswordResetHandler,
  type EmailVerificationLink,
  type JwtClaims,
  type PasswordResetLink,
} from '@nestjs/authentication';
import { Mailer, html } from '@nestjs/mail';
import { DataSource } from 'typeorm';
import { userView, type AuthUser, type UserRow } from '../database/models';

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: AuthUser;
  }
}

@Injectable()
export class JwtAuth extends JwtBearerProvider<AuthUser> {
  constructor(
    private readonly db: DataSource,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this);
  }
  async validate(claims: JwtClaims) {
    if (!claims.sub || !/^[0-9a-f-]{36}$/i.test(claims.sub)) return null;
    const rows: UserRow[] = await this.db.query(
      'SELECT * FROM users WHERE id=$1 AND active=true',
      [claims.sub],
    );
    const user = rows[0];
    if (!user || claims.ver !== user.token_version) return null;
    return userView(user);
  }
}

@Injectable()
export class VerificationHandler extends EmailVerificationHandler {
  constructor(
    private readonly db: DataSource,
    private readonly mail: Mailer,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerHandler('emailVerification', this);
  }
  async send(link: EmailVerificationLink) {
    await this.mail.send({
      to: link.email,
      subject: 'Verify your booking account',
      html: html`<p>
        Confirm your email address: <a href="${link.url}">Verify email</a>
      </p>`,
    });
  }
  async markVerified(userId: string, email: string) {
    const result = await this.db.query(
      'UPDATE users SET email_verified=true WHERE id=$1 AND email=$2 RETURNING id',
      [userId, email],
    );
    return result[0].length > 0;
  }
}

@Injectable()
export class ResetHandler extends PasswordResetHandler {
  constructor(
    private readonly db: DataSource,
    private readonly mail: Mailer,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerHandler('passwordReset', this);
  }
  async findUser(email: string) {
    const rows: UserRow[] = await this.db.query(
      'SELECT * FROM users WHERE email=$1 AND active=true',
      [email],
    );
    return rows[0]
      ? {
          id: rows[0].id,
          email: rows[0].email,
          passwordHash: rows[0].password_hash,
        }
      : null;
  }
  async send(link: PasswordResetLink) {
    await this.mail.send({
      to: link.email,
      subject: 'Reset your booking account password',
      html: html`<p>
        <a href="${link.url}">Reset password</a>. This link expires in one hour.
      </p>`,
    });
  }
  async updatePassword(userId: string, hash: string) {
    await this.db.query(
      'UPDATE users SET password_hash=$2,token_version=token_version+1 WHERE id=$1',
      [userId, hash],
    );
  }
}
