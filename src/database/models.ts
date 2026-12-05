export type Role = 'MANAGER' | 'STAFF';
export type BookingStatus =
  | 'HELD'
  | 'PENDING'
  | 'CONFIRMED'
  | 'CANCELLED'
  | 'REJECTED'
  | 'COMPLETED'
  | 'NO_SHOW'
  | 'EXPIRED';
export interface UserRow {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  email_verified: boolean;
  active: boolean;
  platform_admin: boolean;
  token_version: number;
  created_at: Date;
}
export interface AuthUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  platformAdmin: boolean;
}
export interface OrganisationRow {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  created_at: Date;
}
export interface ResourceRow {
  id: string;
  organisation_id: string;
  name: string;
  description: string;
  type: string;
  timezone: string;
  location: string;
  capacity: number;
  active: boolean;
  public: boolean;
  approval_required: boolean;
  pending_blocks: boolean;
  min_duration_minutes: number;
  max_duration_minutes: number;
  slot_interval_minutes: number;
  buffer_before_minutes: number;
  buffer_after_minutes: number;
  min_notice_minutes: number;
  booking_horizon_days: number;
  cancellation_notice_minutes: number;
  hold_minutes: number;
  created_at: Date;
  updated_at: Date;
}
export interface RuleRow {
  id: string;
  resource_id: string;
  weekday: number;
  start_minute: number;
  end_minute: number;
}
export interface ExceptionRow {
  id: string;
  resource_id: string;
  local_date: string;
  kind: 'CLOSED' | 'OPEN';
  intervals: { startMinute: number; endMinute: number }[];
  reason: string;
}
export interface BlockRow {
  id: string;
  resource_id: string;
  start_at: Date;
  end_at: Date;
  reason: string;
}
export interface BookingRow {
  id: string;
  reference: string;
  organisation_id: string;
  resource_id: string;
  customer_user_id: string | null;
  customer_name: string;
  customer_email: string;
  start_at: Date;
  end_at: Date;
  effective_start: Date;
  effective_end: Date;
  quantity: number;
  status: BookingStatus;
  blocks_capacity: boolean;
  hold_expires_at: Date | null;
  management_hash: string | null;
  notes: string;
  cancellation_reason: string | null;
  created_at: Date;
  updated_at: Date;
  version: number;
}
export function userView(row: UserRow): AuthUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: row.email_verified,
    platformAdmin: row.platform_admin,
  };
}
export function resourceView(r: ResourceRow) {
  return {
    id: r.id,
    organisationId: r.organisation_id,
    name: r.name,
    description: r.description,
    type: r.type,
    timezone: r.timezone,
    location: r.location,
    capacity: r.capacity,
    active: r.active,
    public: r.public,
    approvalRequired: r.approval_required,
    pendingBlocks: r.pending_blocks,
    minDurationMinutes: r.min_duration_minutes,
    maxDurationMinutes: r.max_duration_minutes,
    slotIntervalMinutes: r.slot_interval_minutes,
    bufferBeforeMinutes: r.buffer_before_minutes,
    bufferAfterMinutes: r.buffer_after_minutes,
    minNoticeMinutes: r.min_notice_minutes,
    bookingHorizonDays: r.booking_horizon_days,
    cancellationNoticeMinutes: r.cancellation_notice_minutes,
    holdMinutes: r.hold_minutes,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
export function bookingView(b: BookingRow, now = new Date()) {
  const expired = b.status === 'HELD' && b.hold_expires_at! <= now;
  return {
    id: b.id,
    reference: b.reference,
    organisationId: b.organisation_id,
    resourceId: b.resource_id,
    customer: {
      id: b.customer_user_id,
      name: b.customer_name,
      email: b.customer_email,
    },
    startAt: b.start_at,
    endAt: b.end_at,
    quantity: b.quantity,
    status: expired ? 'EXPIRED' : b.status,
    holdExpiresAt: b.hold_expires_at,
    notes: b.notes,
    cancellationReason: b.cancellation_reason,
    version: b.version,
    createdAt: b.created_at,
    updatedAt: b.updated_at,
  };
}
