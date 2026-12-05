import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { OutboxModule, OutboxStorage } from '@nestjs/outbox';
import { fromTypeOrm, PostgresOutboxStore } from '@nestjs/outbox/postgres';
import { FileMailTransport, MailModule, SmtpTransport } from '@nestjs/mail';
import { TerminusModule } from '@nestjs/terminus';
import { DataSource } from 'typeorm';
import { validateEnvironment } from './config/environment';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './auth/auth.module';
import { OrganisationsModule } from './organisations/organisations.module';
import { ResourcesModule } from './resources/resources.module';
import { BookingsModule } from './bookings/bookings.module';
import { RateLimitModule } from './config/rate-limit.module';
import { HealthController } from './health/health.controller';
import { ApiExceptionFilter } from './common/api.filter';
import { ReportsModule } from './reports/reports.module';
import { AdminModule } from './admin/admin.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment }),
    DatabaseModule,
    AuthenticationModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        accessToken: {
          key: config.getOrThrow<string>('JWT_SECRET'),
          ttl: '15m',
          issuer: 'booking-engine',
          audience: 'booking-api',
        },
        refreshToken: { ttl: '7d', absoluteTtl: '30d' },
        emailVerification: {
          url: new URL(
            '/verify-email',
            config.getOrThrow<string>('FRONTEND_URL'),
          ).toString(),
        },
        passwordReset: {
          url: new URL(
            '/reset-password',
            config.getOrThrow<string>('FRONTEND_URL'),
          ).toString(),
        },
      }),
    }),
    AuthorizationModule.forRoot(),
    RateLimitModule,
    MailModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        from: config.getOrThrow<string>('MAIL_FROM'),
        transport:
          config.get<string>('MAIL_TRANSPORT') === 'smtp'
            ? new SmtpTransport({
                host: config.getOrThrow<string>('SMTP_HOST'),
                port: config.getOrThrow<number>('SMTP_PORT'),
                secure: config.get<string>('SMTP_SECURE') === 'true',
                ...(config.get<string>('SMTP_USER')
                  ? {
                      auth: {
                        user: config.getOrThrow<string>('SMTP_USER'),
                        pass: config.getOrThrow<string>('SMTP_PASSWORD'),
                      },
                    }
                  : {}),
                timeouts: { connect: '5s', command: '5s', data: '10s' },
              })
            : new FileMailTransport({
                directory: config.getOrThrow<string>('MAIL_DIRECTORY'),
                log: false,
              }),
      }),
    }),
    OutboxModule.forRoot({
      relay: { pollInterval: '1s', lease: '60s', publishTimeout: '20s' },
      retry: { attempts: 12 },
    }),
    TerminusModule.forRoot({ gracefulShutdownTimeoutMs: 1000 }),
    AuthModule,
    OrganisationsModule,
    ResourcesModule,
    BookingsModule,
    ReportsModule,
    AdminModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: ApiExceptionFilter },
    {
      provide: PostgresOutboxStore,
      inject: [DataSource, OutboxStorage],
      useFactory: (db: DataSource, storage: OutboxStorage) =>
        new PostgresOutboxStore(
          { executor: fromTypeOrm(db), migrate: false },
          storage,
        ),
    },
  ],
})
export class AppModule {}
