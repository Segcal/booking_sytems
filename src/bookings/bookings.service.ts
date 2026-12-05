import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { ApiError } from '../common/api-error';
import { audit } from '../common/audit';
import { pageResult } from '../common/schemas';
import {
  bookingView,
  type AuthUser,
  type BookingRow,
  type BookingStatus,
  type ResourceRow,
} from '../database/models';
import { AccessService } from '../organisations/access.service';
import { ResourcesService } from '../resources/resources.service';
import { SchedulingRepository } from '../scheduling/scheduling.repository';
import { generateSlots, slotProblem } from '../scheduling/scheduling.engine';
import {
  managementToken,
  NotificationsService,
} from '../notifications/notifications.service';
import {
  bookingQuery,
  calendarQuery,
  type CreateBooking,
} from './bookings.schemas';

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

@Injectable()
export class BookingsService {
  constructor(
    private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly resources: ResourcesService,
    private readonly schedules: SchedulingRepository,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
  ) {}

  private async now(tx: EntityManager): Promise<Date> {
    return (await tx.query('SELECT clock_timestamp() AS now'))[0].now;
  }
  private token(id: string) {
    return managementToken(id, this.config.getOrThrow<string>('JWT_SECRET'));
  }

  async create(
    input: CreateBooking,
    idempotencyKey: string | undefined,
    user: AuthUser | null,
    held = false,
  ) {
    if (!idempotencyKey || !/^[a-zA-Z0-9_-]{16,128}$/.test(idempotencyKey))
      throw new ApiError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Send an Idempotency-Key header containing 16-128 letters, digits, underscores or hyphens',
      );
    if (!user && !input.customer)
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Guest bookings require customer name and email',
      );
    const identity = user?.id ?? input.customer!.email;
    const scope = `${held ? 'hold' : 'booking'}:${user ? 'user' : 'guest'}:${identity}`;
    const fingerprint = sha256(JSON.stringify(input));
    return this.db.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `${scope}:${idempotencyKey}`,
      ]);
      const prior = await tx.query(
        'SELECT * FROM idempotency_records WHERE scope=$1 AND key=$2',
        [scope, idempotencyKey],
      );
      if (prior[0]) {
        if (prior[0].fingerprint !== fingerprint)
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'This key was already used with a different request',
          );
        return {
          ...prior[0].response,
          replayed: true,
          ...(!user
            ? { managementToken: this.token(prior[0].booking_id) }
            : {}),
        };
      }
      const resource = await this.resources.get(
        input.resourceId,
        undefined,
        tx,
        true,
      );
      const internal = user
        ? await this.access.canResource(
            user.id,
            resource.organisation_id,
            resource.id,
            tx,
          )
        : false;
      if (!resource.active || (!resource.public && !internal))
        throw new ApiError(404, 'NOT_FOUND', 'Resource not found');
      if (user && input.customer && !internal)
        throw new ApiError(
          403,
          'FORBIDDEN',
          'Only assigned staff can create a booking for another customer',
        );
      const customer = input.customer ?? {
        name: user!.name,
        email: user!.email,
      };
      const customerUserId =
        user && customer.email === user.email ? user.id : null;
      const now = await this.now(tx);
      const start = new Date(input.startAt),
        end = new Date(input.endAt);
      await this.validateSlot(tx, resource, start, end, input.quantity, now);
      const id = randomUUID(),
        status: BookingStatus = held
          ? 'HELD'
          : resource.approval_required
            ? 'PENDING'
            : 'CONFIRMED';
      const expiry = held
        ? new Date(
            Math.min(
              now.getTime() + resource.hold_minutes * 60000,
              start.getTime(),
            ),
          )
        : null;
      if (held && expiry!.getTime() <= now.getTime())
        throw new ApiError(
          409,
          'BOOKING_POLICY_VIOLATION',
          'A hold must expire before the booking begins',
        );
      const rows: BookingRow[] = await tx.query(
        `INSERT INTO bookings(id,reference,organisation_id,resource_id,
        customer_user_id,customer_name,customer_email,start_at,end_at,effective_start,effective_end,quantity,status,blocks_capacity,hold_expires_at,management_hash,notes)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
        [
          id,
          `BK-${randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()}`,
          resource.organisation_id,
          resource.id,
          customerUserId,
          customer.name,
          customer.email,
          start,
          end,
          new Date(start.getTime() - resource.buffer_before_minutes * 60000),
          new Date(end.getTime() + resource.buffer_after_minutes * 60000),
          input.quantity,
          status,
          status !== 'PENDING' || resource.pending_blocks,
          expiry,
          !customerUserId ? sha256(this.token(id)) : null,
          input.notes,
        ],
      );
      const booking = rows[0];
      await tx.query(
        'INSERT INTO idempotency_records(scope,key,fingerprint,booking_id,response) VALUES($1,$2,$3,$4,$5)',
        [
          scope,
          idempotencyKey,
          fingerprint,
          id,
          JSON.stringify(bookingView(booking)),
        ],
      );
      await audit(
        tx,
        resource.organisation_id,
        user?.id ?? null,
        `booking.${status.toLowerCase()}`,
        id,
        { status, startAt: start.toISOString(), endAt: end.toISOString() },
        id,
      );
      await this.notifications.bookingChanged(
        tx,
        booking,
        resource,
        `booking.${status.toLowerCase()}`,
      );
      return this.creationView(booking, !user, false);
    });
  }

  private creationView(booking: BookingRow, guest: boolean, replayed: boolean) {
    return {
      ...bookingView(booking),
      replayed,
      ...(guest ? { managementToken: this.token(booking.id) } : {}),
    };
  }
  private async validateSlot(
    tx: EntityManager,
    resource: ResourceRow,
    start: Date,
    end: Date,
    quantity: number,
    now: Date,
    excludeId?: string,
  ) {
    const from = new Date(start.getTime() - 86400000),
      to = new Date(end.getTime() + 4 * 86400000);
    const data = await this.schedules.load(resource.id, from, to, tx);
    const problem = slotProblem(
      resource,
      { start: start.getTime(), end: end.getTime(), quantity },
      data,
      now.getTime(),
      excludeId,
    );
    if (problem) {
      const date = DateTime.fromJSDate(start, {
        zone: resource.timezone,
      }).toISODate()!;
      const duration = (end.getTime() - start.getTime()) / 60000;
      const alternatives =
        duration >= resource.min_duration_minutes &&
        duration <= resource.max_duration_minutes
          ? generateSlots(
              resource,
              data,
              date,
              3,
              duration,
              quantity,
              now.getTime(),
              excludeId,
            )
              .sort(
                (a, b) =>
                  Math.abs(Date.parse(a.startAt) - start.getTime()) -
                  Math.abs(Date.parse(b.startAt) - start.getTime()),
              )
              .slice(0, 5)
          : [];
      throw new ApiError(
        409,
        'SLOT_UNAVAILABLE',
        'The selected time is unavailable',
        { reason: problem, alternatives },
      );
    }
  }

  private async permitted(
    booking: BookingRow,
    user: AuthUser | null,
    guestToken?: string,
    tx: EntityManager = this.db.manager,
  ): Promise<'CUSTOMER' | 'STAFF'> {
    if (user) {
      if (
        await this.access.canResource(
          user.id,
          booking.organisation_id,
          booking.resource_id,
          tx,
        )
      )
        return 'STAFF';
      if (booking.customer_user_id === user.id) return 'CUSTOMER';
      throw new ApiError(404, 'NOT_FOUND', 'Booking not found');
    }
    if (guestToken && guestToken.length <= 128 && booking.management_hash) {
      const expected = Buffer.from(booking.management_hash, 'hex'),
        provided = Buffer.from(sha256(guestToken), 'hex');
      const now = Date.now();
      if (
        expected.length === provided.length &&
        timingSafeEqual(expected, provided) &&
        now < booking.end_at.getTime() + 30 * 86400000
      )
        return 'CUSTOMER';
    }
    throw new ApiError(404, 'NOT_FOUND', 'Booking not found');
  }

  private async visibleBooking(
    id: string,
    user: AuthUser | null,
    tx: EntityManager = this.db.manager,
  ): Promise<BookingRow> {
    const rows: BookingRow[] = user
      ? await tx.query(
          `SELECT b.* FROM bookings b WHERE b.id=$1 AND
      (b.customer_user_id=$2 OR EXISTS(SELECT 1 FROM memberships m WHERE m.organisation_id=b.organisation_id AND m.user_id=$2
        AND (m.role='MANAGER' OR EXISTS(SELECT 1 FROM resource_assignments a WHERE a.resource_id=b.resource_id AND a.user_id=$2)))
       OR EXISTS(SELECT 1 FROM support_grants g JOIN users u ON u.id=g.user_id WHERE g.organisation_id=b.organisation_id
        AND g.user_id=$2 AND g.expires_at>clock_timestamp() AND u.active AND u.platform_admin))`,
          [id, user.id],
        )
      : await tx.query(
          'SELECT * FROM bookings WHERE id=$1 AND management_hash IS NOT NULL',
          [id],
        );
    if (!rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Booking not found');
    return rows[0];
  }

  async detail(id: string, user: AuthUser | null, guestToken?: string) {
    const booking = await this.visibleBooking(id, user);
    await this.permitted(booking, user, guestToken);
    const events = await this.db.query(
      'SELECT id,action,data,created_at AS "createdAt" FROM audit_events WHERE booking_id=$1 ORDER BY created_at,id',
      [id],
    );
    return { ...bookingView(booking), events };
  }

  async list(user: AuthUser, query: z.infer<typeof bookingQuery>) {
    let manager = false;
    if (query.organisationId)
      manager =
        (await this.access.membership(user.id, query.organisationId)) ===
        'MANAGER';
    const now = new Date();
    const rows: BookingRow[] = await this.db.query(
      `SELECT b.* FROM bookings b WHERE
      (($2::uuid IS NULL AND b.customer_user_id=$1) OR (b.organisation_id=$2 AND ($3::boolean OR EXISTS(SELECT 1 FROM resource_assignments a WHERE a.resource_id=b.resource_id AND a.user_id=$1))))
      AND ($4::uuid IS NULL OR b.id>$4) AND ($5::uuid IS NULL OR b.resource_id=$5)
      AND ($6::text IS NULL OR (CASE WHEN b.status='HELD' AND b.hold_expires_at<=$10 THEN 'EXPIRED' ELSE b.status END)=$6)
      AND ($7::timestamptz IS NULL OR b.end_at>$7) AND ($8::timestamptz IS NULL OR b.start_at<$8)
      ORDER BY b.id LIMIT $9`,
      [
        user.id,
        query.organisationId ?? null,
        manager,
        query.after ?? null,
        query.resourceId ?? null,
        query.status ?? null,
        query.from ?? null,
        query.to ?? null,
        query.limit + 1,
        now,
      ],
    );
    return pageResult(
      rows.map((b) => bookingView(b, now)),
      query.limit,
    );
  }

  async calendar(user: AuthUser, query: z.infer<typeof calendarQuery>) {
    const manager =
      (await this.access.membership(user.id, query.organisationId)) ===
      'MANAGER';
    const rows: BookingRow[] = await this.db.query(
      `SELECT b.* FROM bookings b WHERE b.organisation_id=$1 AND b.start_at<$3 AND b.end_at>$2
      AND ($4::uuid IS NULL OR b.resource_id=$4) AND ($5::boolean OR EXISTS(SELECT 1 FROM resource_assignments a WHERE a.resource_id=b.resource_id AND a.user_id=$6))
      ORDER BY b.start_at,b.id LIMIT 2001`,
      [
        query.organisationId,
        query.from,
        query.to,
        query.resourceId ?? null,
        manager,
        user.id,
      ],
    );
    if (rows.length > 2000)
      throw new ApiError(
        400,
        'RANGE_TOO_LARGE',
        'Narrow the calendar date range or resource filter',
      );
    return { data: rows.map((b) => bookingView(b)) };
  }

  async mutate(
    id: string,
    version: number,
    action: 'cancel' | 'reschedule' | 'confirm-hold' | 'status',
    user: AuthUser | null,
    input: {
      startAt?: string;
      endAt?: string;
      reason?: string;
      status?: BookingStatus;
    } = {},
    guestToken?: string,
  ) {
    return this.db.transaction(async (tx) => {
      const initial = await this.visibleBooking(id, user, tx);
      await this.permitted(initial, user, guestToken, tx);
      // All reservation writers take the resource lock first, then the booking lock.
      const resource = await this.resources.get(
        initial.resource_id,
        initial.organisation_id,
        tx,
        true,
      );
      const rows: BookingRow[] = await tx.query(
        'SELECT * FROM bookings WHERE id=$1 FOR UPDATE',
        [id],
      );
      const booking = rows[0],
        role = await this.permitted(booking, user, guestToken, tx),
        now = await this.now(tx);
      if (booking.version !== version)
        throw new ApiError(
          409,
          'VERSION_CONFLICT',
          'The booking changed. Refresh it before trying again.',
        );
      if (booking.status === 'HELD' && booking.hold_expires_at! <= now)
        throw new ApiError(409, 'HOLD_EXPIRED', 'The hold has expired');
      const active = ['HELD', 'PENDING', 'CONFIRMED'].includes(booking.status);
      if (!active)
        throw new ApiError(
          409,
          'INVALID_STATUS_TRANSITION',
          'This booking is already final',
        );
      let status = booking.status,
        blocks = booking.blocks_capacity;
      let start = booking.start_at,
        end = booking.end_at;
      let effectiveStart = booking.effective_start,
        effectiveEnd = booking.effective_end;
      if (action === 'cancel' || action === 'reschedule') {
        if (
          start <= now ||
          (role === 'CUSTOMER' &&
            start.getTime() - now.getTime() <
              resource.cancellation_notice_minutes * 60000)
        ) {
          throw new ApiError(
            409,
            'BOOKING_POLICY_VIOLATION',
            'The cancellation or rescheduling deadline has passed',
          );
        }
        if (action === 'cancel') {
          status = 'CANCELLED';
          blocks = false;
        } else {
          if (booking.status === 'HELD')
            throw new ApiError(
              409,
              'INVALID_STATUS_TRANSITION',
              'Cancel a hold and create a new one to change its time',
            );
          start = new Date(input.startAt!);
          end = new Date(input.endAt!);
          await this.validateSlot(
            tx,
            resource,
            start,
            end,
            booking.quantity,
            now,
            id,
          );
          effectiveStart = new Date(
            start.getTime() - resource.buffer_before_minutes * 60000,
          );
          effectiveEnd = new Date(
            end.getTime() + resource.buffer_after_minutes * 60000,
          );
          status = resource.approval_required ? 'PENDING' : 'CONFIRMED';
          blocks = status !== 'PENDING' || resource.pending_blocks;
        }
      } else if (action === 'confirm-hold') {
        if (booking.status !== 'HELD')
          throw new ApiError(
            409,
            'INVALID_STATUS_TRANSITION',
            'Only a hold can be confirmed through this endpoint',
          );
        await this.validateSlot(
          tx,
          resource,
          start,
          end,
          booking.quantity,
          now,
          id,
        );
        status = resource.approval_required ? 'PENDING' : 'CONFIRMED';
        blocks = status !== 'PENDING' || resource.pending_blocks;
      } else {
        if (role !== 'STAFF') {
          // A staff member may also be the customer: explicitly check their organisation permission.
          if (!user)
            throw new ApiError(
              403,
              'FORBIDDEN',
              'Staff permission is required',
            );
          await this.access.resource(
            user.id,
            booking.organisation_id,
            booking.resource_id,
            tx,
          );
        }
        status = input.status!;
        const allowed =
          (booking.status === 'PENDING' &&
            (status === 'CONFIRMED' || status === 'REJECTED')) ||
          (booking.status === 'CONFIRMED' &&
            (status === 'COMPLETED' || status === 'NO_SHOW'));
        if (!allowed)
          throw new ApiError(
            409,
            'INVALID_STATUS_TRANSITION',
            'This status transition is not allowed',
          );
        if (
          (status === 'COMPLETED' || status === 'NO_SHOW') &&
          booking.end_at > now
        )
          throw new ApiError(
            409,
            'BOOKING_POLICY_VIOLATION',
            'The booking must end before it is marked completed or no-show',
          );
        if (status === 'CONFIRMED')
          await this.validateSlot(
            tx,
            resource,
            start,
            end,
            booking.quantity,
            now,
            id,
          );
        // Completion retains cleanup time until effective_end; elapsed intervals naturally stop blocking.
        blocks = ['CONFIRMED', 'COMPLETED', 'NO_SHOW'].includes(status);
      }
      const result = await tx.query(
        `UPDATE bookings SET status=$2,blocks_capacity=$3,start_at=$4,end_at=$5,effective_start=$6,effective_end=$7,
        hold_expires_at=NULL,cancellation_reason=$8,version=version+1,updated_at=now() WHERE id=$1 RETURNING *`,
        [
          id,
          status,
          blocks,
          start,
          end,
          effectiveStart,
          effectiveEnd,
          action === 'cancel'
            ? (input.reason ?? '')
            : booking.cancellation_reason,
        ],
      );
      const updated: BookingRow = result[0][0];
      const event =
        action === 'reschedule'
          ? 'booking.rescheduled'
          : `booking.${status.toLowerCase()}`;
      await audit(
        tx,
        booking.organisation_id,
        user?.id ?? null,
        event,
        id,
        {
          previousStatus: booking.status,
          status,
          previousStartAt: booking.start_at.toISOString(),
          startAt: start.toISOString(),
          previousEndAt: booking.end_at.toISOString(),
          endAt: end.toISOString(),
          previousVersion: booking.version,
          version: updated.version,
          reason: input.reason ?? null,
        },
        id,
      );
      await this.notifications.bookingChanged(tx, updated, resource, event);
      return bookingView(updated, now);
    });
  }
}
