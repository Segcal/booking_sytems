import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  OnOutboxMessage,
  Outbox,
  type OutboxHandlerContext,
} from '@nestjs/outbox';
import { Mailer, html } from '@nestjs/mail';
import { DataSource, EntityManager } from 'typeorm';
import { randomUUID, createHmac } from 'node:crypto';
import { DateTime } from 'luxon';
import type { BookingRow, ResourceRow } from '../database/models';

export function managementToken(bookingId: string, secret: string) {
  return createHmac('sha256', secret)
    .update(`booking-management:v1:${bookingId}`)
    .digest('base64url');
}
interface NotificationPayload {
  notificationId: string;
  bookingId: string;
  reference: string;
  resourceName: string;
  startAt: string;
  timezone: string;
  status: string;
  version: number;
  reminder: boolean;
}

@Injectable()
export class NotificationsService {
  constructor(
    private readonly db: DataSource,
    private readonly outbox: Outbox<EntityManager>,
    private readonly mail: Mailer,
    private readonly config: ConfigService,
  ) {}

  async bookingChanged(
    tx: EntityManager,
    booking: BookingRow,
    resource: ResourceRow,
    event: string,
  ) {
    const recipients: { email: string; userId: string | null }[] = [
      { email: booking.customer_email, userId: booking.customer_user_id },
    ];
    const team: { email: string; id: string }[] = await tx.query(
      `SELECT DISTINCT u.email,u.id FROM users u JOIN memberships m ON m.user_id=u.id
      WHERE m.organisation_id=$1 AND u.active AND (m.role='MANAGER' OR EXISTS(SELECT 1 FROM resource_assignments a WHERE a.resource_id=$2 AND a.user_id=u.id))`,
      [booking.organisation_id, booking.resource_id],
    );
    for (const user of team)
      if (!recipients.some((r) => r.email === user.email))
        recipients.push({ email: user.email, userId: user.id });
    for (const recipient of recipients)
      await this.enqueue(
        tx,
        booking,
        resource,
        event,
        recipient.email,
        recipient.userId,
      );
    if (booking.status === 'CONFIRMED') {
      for (const hours of [24, 1]) {
        const due = new Date(booking.start_at.getTime() - hours * 3600000);
        if (due.getTime() > Date.now())
          await this.enqueue(
            tx,
            booking,
            resource,
            `reminder.${hours}h`,
            booking.customer_email,
            booking.customer_user_id,
            due,
          );
      }
    }
  }
  private async enqueue(
    tx: EntityManager,
    booking: BookingRow,
    resource: ResourceRow,
    event: string,
    recipient: string,
    userId: string | null,
    due?: Date,
  ) {
    const id = randomUUID();
    await tx.query(
      `INSERT INTO notifications(id,organisation_id,booking_id,user_id,recipient,event_type) VALUES($1,$2,$3,$4,$5,$6)`,
      [id, booking.organisation_id, booking.id, userId, recipient, event],
    );
    const payload: NotificationPayload = {
      notificationId: id,
      bookingId: booking.id,
      reference: booking.reference,
      resourceName: resource.name,
      startAt: booking.start_at.toISOString(),
      timezone: resource.timezone,
      status: booking.status,
      version: booking.version,
      reminder: !!due,
    };
    await this.outbox.add(tx, {
      id,
      topic: 'notification.email',
      payload,
      ...(due ? { availableAt: due } : {}),
      key: due ? `reminder:${id}` : `booking:${booking.id}`,
    });
  }

  @OnOutboxMessage('notification.email', { consumer: 'booking-email-v1' })
  async deliver(
    payload: NotificationPayload,
    context: OutboxHandlerContext<EntityManager>,
  ) {
    const rows = await this.db.query(
      `SELECT n.*,b.status AS booking_status,b.version AS booking_version,
      b.customer_user_id,b.management_hash,p.reminders FROM notifications n
      JOIN bookings b ON b.id=n.booking_id LEFT JOIN notification_preferences p ON p.user_id=n.user_id WHERE n.id=$1`,
      [payload.notificationId],
    );
    const notification = rows[0];
    if (!notification || notification.status === 'SENT') return;
    if (
      payload.reminder &&
      (notification.booking_status !== 'CONFIRMED' ||
        notification.booking_version !== payload.version ||
        notification.reminders === false)
    ) {
      await this.db.query(
        `UPDATE notifications SET status='SENT',failure_reason='Superseded or reminders disabled' WHERE id=$1`,
        [payload.notificationId],
      );
      return;
    }
    const localTime = DateTime.fromISO(payload.startAt)
      .setZone(payload.timezone)
      .toFormat('ccc, dd LLL yyyy HH:mm ZZZZ');
    const url = new URL(
      `/bookings/${payload.bookingId}`,
      this.config.getOrThrow<string>('FRONTEND_URL'),
    );
    if (
      notification.management_hash &&
      notification.recipient &&
      !notification.customer_user_id
    ) {
      // Only send the guest capability to the customer, never to organisation staff.
      const booking: BookingRow[] = await this.db.query(
        'SELECT * FROM bookings WHERE id=$1',
        [payload.bookingId],
      );
      if (booking[0]?.customer_email === notification.recipient)
        url.hash = `token=${managementToken(payload.bookingId, this.config.getOrThrow<string>('JWT_SECRET'))}`;
    }
    try {
      await this.mail.send({
        to: notification.recipient,
        subject: `${payload.reminder ? 'Booking reminder' : `Booking ${payload.status.toLowerCase()}`} - ${payload.reference}`,
        html: html`<p>Your booking reference is ${payload.reference}.</p>
          <p>${payload.resourceName}: ${localTime} (${payload.timezone}).</p>
          <p>Status: ${payload.status}.</p>
          <p><a href="${url.toString()}">View booking</a></p>`,
        idempotencyKey: payload.notificationId,
        signal: context.signal,
        retry: false,
      });
      await this.db.query(
        `UPDATE notifications SET status='SENT',sent_at=now(),attempts=attempts+1,failure_reason=NULL WHERE id=$1`,
        [payload.notificationId],
      );
    } catch {
      await this.db.query(
        `UPDATE notifications SET status='FAILED',attempts=attempts+1,failure_reason='Delivery failed; outbox will retry' WHERE id=$1`,
        [payload.notificationId],
      );
      throw new Error('Notification delivery failed');
    }
  }
}
