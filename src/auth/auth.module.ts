import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthStore } from './auth.store';
import { JwtAuth, ResetHandler, VerificationHandler } from './auth.providers';

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    AuthStore,
    JwtAuth,
    ResetHandler,
    VerificationHandler,
  ],
})
export class AuthModule {}
