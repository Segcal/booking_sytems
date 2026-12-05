import type { MigrationInterface, QueryRunner } from 'typeorm';
import { PostgresOutboxStore } from '@nestjs/outbox/postgres';

export class InitialSchema1796342400000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE users (
        id uuid PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE,
        password_hash text NOT NULL, email_verified boolean NOT NULL DEFAULT false,
        active boolean NOT NULL DEFAULT true, platform_admin boolean NOT NULL DEFAULT false, token_version integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE organisations (
        id uuid PRIMARY KEY, name text NOT NULL, slug text NOT NULL UNIQUE,
        timezone text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE memberships (
        organisation_id uuid NOT NULL REFERENCES organisations(id),
        user_id uuid NOT NULL REFERENCES users(id),
        role text NOT NULL CHECK (role IN ('MANAGER', 'STAFF')),
        PRIMARY KEY (organisation_id, user_id)
      );
      CREATE INDEX memberships_user_idx ON memberships(user_id);
      CREATE TABLE support_grants (
        organisation_id uuid NOT NULL REFERENCES organisations(id), user_id uuid NOT NULL REFERENCES users(id),
        reason text NOT NULL, expires_at timestamptz NOT NULL, PRIMARY KEY(organisation_id,user_id)
      );
      CREATE TABLE platform_audit_events (
        id uuid PRIMARY KEY, actor_id uuid REFERENCES users(id), action text NOT NULL,
        target_id uuid, data jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE resources (
        id uuid PRIMARY KEY, organisation_id uuid NOT NULL REFERENCES organisations(id),
        name text NOT NULL, description text NOT NULL DEFAULT '', type text NOT NULL DEFAULT 'GENERAL',
        timezone text NOT NULL, location text NOT NULL DEFAULT '',
        capacity integer NOT NULL DEFAULT 1 CHECK (capacity BETWEEN 1 AND 10000),
        active boolean NOT NULL DEFAULT true, public boolean NOT NULL DEFAULT true,
        approval_required boolean NOT NULL DEFAULT false, pending_blocks boolean NOT NULL DEFAULT true,
        min_duration_minutes integer NOT NULL DEFAULT 30 CHECK (min_duration_minutes > 0),
        max_duration_minutes integer NOT NULL DEFAULT 480,
        slot_interval_minutes integer NOT NULL DEFAULT 30 CHECK (slot_interval_minutes > 0),
        buffer_before_minutes integer NOT NULL DEFAULT 0 CHECK (buffer_before_minutes >= 0),
        buffer_after_minutes integer NOT NULL DEFAULT 0 CHECK (buffer_after_minutes >= 0),
        min_notice_minutes integer NOT NULL DEFAULT 0 CHECK (min_notice_minutes >= 0),
        booking_horizon_days integer NOT NULL DEFAULT 90 CHECK (booking_horizon_days > 0),
        cancellation_notice_minutes integer NOT NULL DEFAULT 0 CHECK (cancellation_notice_minutes >= 0),
        hold_minutes integer NOT NULL DEFAULT 10 CHECK (hold_minutes BETWEEN 1 AND 60),
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id, organisation_id), CHECK (max_duration_minutes >= min_duration_minutes)
      );
      CREATE INDEX resources_org_idx ON resources(organisation_id, id);
      CREATE TABLE resource_assignments (
        resource_id uuid NOT NULL, organisation_id uuid NOT NULL, user_id uuid NOT NULL,
        PRIMARY KEY(resource_id, user_id),
        FOREIGN KEY(resource_id, organisation_id) REFERENCES resources(id, organisation_id),
        FOREIGN KEY(organisation_id, user_id) REFERENCES memberships(organisation_id, user_id) ON DELETE CASCADE
      );
      CREATE TABLE availability_rules (
        id uuid PRIMARY KEY, resource_id uuid NOT NULL REFERENCES resources(id),
        weekday integer NOT NULL CHECK (weekday BETWEEN 1 AND 7),
        start_minute integer NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
        end_minute integer NOT NULL CHECK (end_minute BETWEEN 1 AND 1440),
        CHECK (start_minute < end_minute), UNIQUE(resource_id, weekday, start_minute)
      );
      CREATE TABLE availability_exceptions (
        id uuid PRIMARY KEY, resource_id uuid NOT NULL REFERENCES resources(id),
        local_date date NOT NULL, kind text NOT NULL CHECK (kind IN ('CLOSED', 'OPEN')),
        intervals jsonb NOT NULL DEFAULT '[]', reason text NOT NULL DEFAULT '',
        UNIQUE(resource_id, local_date)
      );
      CREATE TABLE resource_blocks (
        id uuid PRIMARY KEY, resource_id uuid NOT NULL REFERENCES resources(id),
        start_at timestamptz NOT NULL, end_at timestamptz NOT NULL, reason text NOT NULL DEFAULT '',
        CHECK (start_at < end_at)
      );
      CREATE INDEX resource_blocks_interval_idx ON resource_blocks(resource_id, start_at, end_at);
      CREATE TABLE bookings (
        id uuid PRIMARY KEY, reference text NOT NULL UNIQUE,
        organisation_id uuid NOT NULL, resource_id uuid NOT NULL,
        customer_user_id uuid REFERENCES users(id), customer_name text NOT NULL, customer_email text NOT NULL,
        start_at timestamptz NOT NULL, end_at timestamptz NOT NULL,
        effective_start timestamptz NOT NULL, effective_end timestamptz NOT NULL,
        quantity integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
        status text NOT NULL CHECK (status IN ('HELD','PENDING','CONFIRMED','CANCELLED','REJECTED','COMPLETED','NO_SHOW','EXPIRED')),
        blocks_capacity boolean NOT NULL,
        hold_expires_at timestamptz, management_hash text, notes text NOT NULL DEFAULT '', cancellation_reason text,
        version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(resource_id, organisation_id) REFERENCES resources(id, organisation_id),
        CHECK (start_at < end_at), CHECK (effective_start <= start_at AND effective_end >= end_at),
        CHECK (status != 'HELD' OR hold_expires_at IS NOT NULL),
        CHECK ((status IN ('HELD','CONFIRMED','COMPLETED','NO_SHOW') AND blocks_capacity) OR status='PENDING' OR
          (status IN ('CANCELLED','REJECTED','EXPIRED') AND NOT blocks_capacity))
      );
      CREATE INDEX bookings_resource_interval_idx ON bookings(resource_id, effective_start, effective_end) WHERE blocks_capacity;
      CREATE INDEX bookings_org_idx ON bookings(organisation_id, id);
      CREATE INDEX bookings_customer_idx ON bookings(customer_user_id, id);
      CREATE TABLE audit_events (
        id uuid PRIMARY KEY, organisation_id uuid NOT NULL REFERENCES organisations(id),
        booking_id uuid REFERENCES bookings(id), actor_id uuid REFERENCES users(id),
        action text NOT NULL, target_id uuid NOT NULL, data jsonb NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX audit_org_idx ON audit_events(organisation_id, id);
      CREATE INDEX audit_booking_idx ON audit_events(booking_id, created_at);
      CREATE FUNCTION reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'Audit events are append-only'; END;
      $$;
      CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();
      CREATE TRIGGER platform_audit_append_only BEFORE UPDATE OR DELETE ON platform_audit_events FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();
      CREATE TABLE idempotency_records (
        scope text NOT NULL, key text NOT NULL, fingerprint text NOT NULL, booking_id uuid NOT NULL REFERENCES bookings(id),
        response jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(scope, key)
      );
      CREATE TABLE auth_records (
        kind text NOT NULL, id text NOT NULL, user_id uuid NOT NULL REFERENCES users(id), family_id text,
        expires_at timestamptz NOT NULL, data jsonb NOT NULL, used_at timestamptz,
        PRIMARY KEY(kind, id)
      );
      CREATE INDEX auth_user_idx ON auth_records(user_id, kind);
      CREATE INDEX auth_expiry_idx ON auth_records(expires_at);
      CREATE TABLE revoked_token_families (id text PRIMARY KEY, revoked_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE notifications (
        id uuid PRIMARY KEY, organisation_id uuid REFERENCES organisations(id), booking_id uuid REFERENCES bookings(id),
        user_id uuid REFERENCES users(id), recipient text NOT NULL, event_type text NOT NULL,
        status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT','FAILED')),
        attempts integer NOT NULL DEFAULT 0, sent_at timestamptz, failure_reason text,
        created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(booking_id, event_type, id)
      );
      CREATE INDEX notifications_org_idx ON notifications(organisation_id, id);
      CREATE TABLE notification_preferences (
        user_id uuid PRIMARY KEY REFERENCES users(id), reminders boolean NOT NULL DEFAULT true
      );
      CREATE TABLE rate_limits (key text PRIMARY KEY, hits integer NOT NULL, expires_at timestamptz NOT NULL, blocked_until timestamptz);
    `);
    await q.query(PostgresOutboxStore.migrationSql());
  }

  async down(q: QueryRunner): Promise<void> {
    // The package-owned outbox schema is forward-only and intentionally retained.
    await q.query(`DROP TABLE rate_limits, notification_preferences, notifications, revoked_token_families,
      auth_records, idempotency_records, audit_events, bookings, resource_blocks,
      availability_exceptions, availability_rules, resource_assignments, resources,
      support_grants, platform_audit_events, memberships, organisations, users`);
    await q.query('DROP FUNCTION reject_audit_mutation()');
  }
}
