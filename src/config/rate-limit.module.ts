import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import {
  ThrottlerGuard,
  ThrottlerModule,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import { DataSource } from 'typeorm';

// Database-backed counters are shared by all API instances. The per-key row is the lock.
class PostgresThrottleStore implements ThrottlerStorage {
  constructor(private readonly db: DataSource) {}
  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
  ) {
    const rows = await this.db.query(
      `INSERT INTO rate_limits(key,hits,expires_at,blocked_until) VALUES($1,1,clock_timestamp()+$2*interval '1 millisecond',NULL)
      ON CONFLICT(key) DO UPDATE SET
        hits=CASE WHEN rate_limits.expires_at<=clock_timestamp() THEN 1 ELSE rate_limits.hits+1 END,
        expires_at=CASE WHEN rate_limits.expires_at<=clock_timestamp() THEN clock_timestamp()+$2*interval '1 millisecond' ELSE rate_limits.expires_at END,
        blocked_until=CASE WHEN rate_limits.blocked_until>clock_timestamp() THEN rate_limits.blocked_until
          WHEN rate_limits.expires_at>clock_timestamp() AND rate_limits.hits+1>$3 THEN clock_timestamp()+$4*interval '1 millisecond' ELSE NULL END
      RETURNING hits, greatest(0,ceil(extract(epoch FROM (expires_at-clock_timestamp()))))::int AS expires,
        greatest(0,ceil(extract(epoch FROM (blocked_until-clock_timestamp()))))::int AS blocked`,
      [key, ttl, limit, blockDuration],
    );
    const r = rows[0];
    return {
      totalHits: r.hits,
      timeToExpire: r.expires,
      isBlocked: r.blocked > 0,
      timeToBlockExpire: r.blocked ?? 0,
    };
  }
}

@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [ConfigService, DataSource],
      useFactory: (config: ConfigService, db: DataSource) => ({
        throttlers: [
          { ttl: 60000, limit: config.getOrThrow<number>('THROTTLE_LIMIT') },
        ],
        storage: new PostgresThrottleStore(db),
      }),
    }),
  ],
  providers: [
    ThrottlerGuard,
    { provide: APP_GUARD, useExisting: ThrottlerGuard },
  ],
})
export class RateLimitModule {}
