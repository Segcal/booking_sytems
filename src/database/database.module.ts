import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InitialSchema1796342400000 } from './migrations/1796342400000-initial-schema';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres' as const,
        url: config.getOrThrow<string>('DATABASE_URL'),
        synchronize: false,
        migrationsRun: false,
        entities: [],
        migrations: [InitialSchema1796342400000],
        retryAttempts: 2,
        extra: {
          max: 20,
          connectionTimeoutMillis: 5000,
          statement_timeout: 15000,
        },
      }),
    }),
  ],
})
export class DatabaseModule {}
