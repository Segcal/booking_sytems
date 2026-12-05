import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  CurrentUser,
  EmailVerificationService,
  PasswordResetService,
  Public,
  TokenService,
} from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { email, password } from '../common/schemas';
import { ApiError } from '../common/api-error';
import type { AuthUser } from '../database/models';
import { AuthService } from './auth.service';

const credentials = z.strictObject({
  email,
  password: z.string().min(1).max(128),
});
const register = z.strictObject({
  name: z.string().trim().min(1).max(120),
  email,
  password,
});
const token = z.strictObject({ token: z.string().min(20).max(512) });
const refresh = z.strictObject({ refreshToken: z.string().min(20).max(512) });
const address = z.strictObject({ email });
const reset = z.strictObject({ token: z.string().min(20).max(512), password });

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly verification: EmailVerificationService,
    private readonly resets: PasswordResetService,
  ) {}

  @Post('register')
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  register(@Body({ schema: register }) body: z.infer<typeof register>) {
    return this.auth.register(body);
  }

  @Post('login')
  @HttpCode(200)
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  login(@Body({ schema: credentials }) body: z.infer<typeof credentials>) {
    return this.auth.login(body);
  }

  @Post('refresh')
  @HttpCode(200)
  @Public()
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  refresh(@Body({ schema: refresh }) body: z.infer<typeof refresh>) {
    return this.tokens.refresh(body.refreshToken);
  }

  @Post('logout')
  @HttpCode(204)
  @Public()
  async logout(@Body({ schema: refresh }) body: z.infer<typeof refresh>) {
    await this.tokens.revoke(body.refreshToken);
  }

  @Get('me')
  @Can.Anyone()
  @ApiBearerAuth()
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user);
  }

  @Post('verify-email')
  @HttpCode(200)
  @Public()
  async verify(@Body({ schema: token }) body: z.infer<typeof token>) {
    if (!(await this.verification.verify(body.token)))
      throw new ApiError(
        400,
        'INVALID_TOKEN',
        'The link is invalid or expired',
      );
    return { verified: true };
  }

  @Post('verification')
  @HttpCode(202)
  @Can.Anyone()
  @ApiBearerAuth()
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  async resend(@CurrentUser() user: AuthUser) {
    if (!user.emailVerified) await this.verification.send(user);
    return { message: 'A verification link has been requested' };
  }

  @Post('forgot-password')
  @HttpCode(202)
  @Public()
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  forgot(@Body({ schema: address }) body: z.infer<typeof address>) {
    this.resets.request(body.email);
    return { message: 'If the account exists, a reset link will be sent' };
  }

  @Post('reset-password')
  @HttpCode(200)
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async reset(@Body({ schema: reset }) body: z.infer<typeof reset>) {
    if (!(await this.resets.reset(body.token, body.password)))
      throw new ApiError(
        400,
        'INVALID_TOKEN',
        'The link is invalid or expired',
      );
    return { message: 'Password updated. Sign in again.' };
  }
}
