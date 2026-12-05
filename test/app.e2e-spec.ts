import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from 'pg';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const base = `${process.env.TEST_API_URL}/api/v1`;
const database = new Client({
  connectionString: process.env.TEST_DATABASE_URL,
});
type Account = {
  accessToken: string;
  refreshToken: string;
  user: { id: string; email: string };
};
let manager: Account,
  customer: Account,
  outsider: Account,
  staff: Account,
  orgId: string;

async function api(
  method: string,
  path: string,
  body?: unknown,
  bearer?: string,
  headers: Record<string, string> = {},
) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
    headers: response.headers,
  };
}
async function register(name: string): Promise<Account> {
  const result = await api('POST', '/auth/register', {
    name,
    email: `${name.toLowerCase()}-${randomUUID()}@example.com`,
    password: 'StrongPassword!123',
  });
  expect(result.status).toBe(201);
  return result.body;
}
async function resource(options: Record<string, unknown> = {}) {
  const result = await api(
    'POST',
    `/organisations/${orgId}/resources`,
    { name: `Resource ${randomUUID()}`, timezone: 'UTC', ...options },
    manager.accessToken,
  );
  expect(result.status).toBe(201);
  const id: string = result.body.id;
  expect(
    (
      await api(
        'PUT',
        `/organisations/${orgId}/resources/${id}/availability/rules`,
        {
          rules: Array.from({ length: 7 }, (_, i) => ({
            weekday: i + 1,
            startMinute: 480,
            endMinute: 1080,
          })),
        },
        manager.accessToken,
      )
    ).status,
  ).toBe(200);
  return id;
}
function at(hour: number, days = 2) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  date.setUTCHours(hour, 0, 0, 0);
  return date.toISOString();
}
function bookingInput(
  resourceId: string,
  start = 9,
  end = 10,
  extra: Record<string, unknown> = {},
) {
  return { resourceId, startAt: at(start), endAt: at(end), ...extra };
}
function book(
  body: unknown,
  account: Account | null = customer,
  key = randomUUID(),
  held = false,
) {
  return api(
    'POST',
    held ? '/bookings/holds' : '/bookings',
    body,
    account?.accessToken,
    { 'Idempotency-Key': key },
  );
}
async function eventually<T>(
  work: () => Promise<T>,
  check: (value: T) => boolean,
): Promise<T> {
  for (let i = 0; i < 80; i++) {
    const value = await work();
    if (check(value)) return value;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error('Expected asynchronous operation did not finish');
}
async function emailToken(address: string, subject: string) {
  return eventually(async () => {
    const names = await readdir(process.env.TEST_MAIL_DIRECTORY!);
    for (const name of names.reverse()) {
      const contents = (
        await readFile(join(process.env.TEST_MAIL_DIRECTORY!, name), 'utf8')
      )
        .replace(/=\r?\n/g, '')
        .replace(/=3D/g, '=');
      if (contents.includes(address) && contents.includes(subject)) {
        const token = contents.match(/[?&]token=([A-Za-z0-9_-]+)/)?.[1];
        if (token) return token;
      }
    }
    return '';
  }, Boolean);
}

beforeAll(async () => {
  await database.connect();
  manager = await register('Manager');
  customer = await register('Customer');
  outsider = await register('Outsider');
  staff = await register('Staff');
  const org = await api(
    'POST',
    '/organisations',
    { name: 'Booking Test', slug: `test-${randomUUID()}`, timezone: 'UTC' },
    manager.accessToken,
  );
  expect(org.status).toBe(201);
  orgId = org.body.id;
  expect(
    (
      await api(
        'POST',
        `/organisations/${orgId}/members`,
        { email: staff.user.email, role: 'STAFF' },
        manager.accessToken,
      )
    ).status,
  ).toBe(201);
}, 30000);
afterEach(async () => {
  await database.query('DELETE FROM rate_limits');
});
afterAll(async () => {
  await database.end();
});

describe('Booking API against PostgreSQL', () => {
  it('retains cleanup buffers when a booking is marked completed', async () => {
    const id = await resource({ bufferAfterMinutes: 120 });
    const created = await book(bookingInput(id));
    await api(
      'PUT',
      `/organisations/${orgId}/resources/${id}/availability/rules`,
      {
        rules: Array.from({ length: 7 }, (_, i) => ({
          weekday: i + 1,
          startMinute: 0,
          endMinute: 1440,
        })),
      },
      manager.accessToken,
    );
    const end = new Date(Date.now() - 60000),
      start = new Date(end.getTime() - 3600000);
    await database.query(
      'UPDATE bookings SET start_at=$2,end_at=$3,effective_start=$2,effective_end=$4 WHERE id=$1',
      [created.body.id, start, end, new Date(end.getTime() + 7200000)],
    );
    const completed = await api(
      'PATCH',
      `/bookings/${created.body.id}/status`,
      { status: 'COMPLETED', version: 1 },
      manager.accessToken,
    );
    expect(completed.status).toBe(200);
    const next = Math.ceil(Date.now() / 1800000) * 1800000;
    const conflict = await book({
      resourceId: id,
      startAt: new Date(next).toISOString(),
      endAt: new Date(next + 1800000).toISOString(),
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.reason).toBe('SLOT_UNAVAILABLE');
  });
  it('preserves organisation permissions when a manager is also the customer', async () => {
    const id = await resource({ cancellationNoticeMinutes: 10000 });
    const created = await book(bookingInput(id), manager);
    expect(created.status).toBe(201);
    expect(
      (
        await api(
          'PATCH',
          `/bookings/${created.body.id}/cancel`,
          { version: 1, reason: 'Manager requested cancellation' },
          manager.accessToken,
        )
      ).status,
    ).toBe(200);
    expect((await api('GET', `/public/resources/${id}`)).status).toBe(200);
    await api(
      'PATCH',
      `/organisations/${orgId}/resources/${id}`,
      { public: false },
      manager.accessToken,
    );
    expect((await api('GET', `/public/resources/${id}`)).status).toBe(404);
  });
  it('rolls back the reservation, audit and idempotency record if outbox persistence fails', async () => {
    const id = await resource(),
      key = randomUUID();
    await database.query(`CREATE FUNCTION fail_test_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Simulated outbox failure'; END; $$;
      CREATE TRIGGER fail_test_outbox BEFORE INSERT ON nest_outbox.messages FOR EACH ROW EXECUTE FUNCTION fail_test_outbox()`);
    try {
      expect((await book(bookingInput(id), customer, key)).status).toBe(500);
      expect(
        (
          await database.query(
            'SELECT count(*)::int AS count FROM bookings WHERE resource_id=$1',
            [id],
          )
        ).rows[0].count,
      ).toBe(0);
      expect(
        (
          await database.query(
            'SELECT count(*)::int AS count FROM idempotency_records WHERE key=$1',
            [key],
          )
        ).rows[0].count,
      ).toBe(0);
    } finally {
      await database.query(
        'DROP TRIGGER fail_test_outbox ON nest_outbox.messages; DROP FUNCTION fail_test_outbox()',
      );
    }
    expect((await book(bookingInput(id), customer, key)).status).toBe(201);
  });
  it('restricts platform administration and requires audited support access', async () => {
    expect(
      (await api('GET', '/admin/users', undefined, customer.accessToken))
        .status,
    ).toBe(403);
    await database.query('UPDATE users SET platform_admin=true WHERE id=$1', [
      outsider.user.id,
    ]);
    expect(
      (await api('GET', '/admin/users', undefined, outsider.accessToken))
        .status,
    ).toBe(200);
    const id = await resource();
    expect(
      (
        await api(
          'GET',
          `/organisations/${orgId}/resources/${id}`,
          undefined,
          outsider.accessToken,
        )
      ).status,
    ).toBe(404);
    const granted = await api(
      'POST',
      '/admin/support-access',
      {
        organisationId: orgId,
        reason: 'Investigate a reported scheduling issue',
      },
      outsider.accessToken,
    );
    expect(granted.status).toBe(200);
    expect(
      (
        await api(
          'GET',
          `/organisations/${orgId}/resources/${id}`,
          undefined,
          outsider.accessToken,
        )
      ).status,
    ).toBe(200);
    await database.query(
      'UPDATE support_grants SET expires_at=clock_timestamp() WHERE user_id=$1',
      [outsider.user.id],
    );
    expect(
      (
        await api(
          'GET',
          `/organisations/${orgId}/resources/${id}`,
          undefined,
          outsider.accessToken,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await api('GET', '/admin/audit', undefined, outsider.accessToken)
      ).body.data.some((e: any) => e.action === 'support.access.granted'),
    ).toBe(true);
  });
  it('serves health, readiness and OpenAPI request schemas', async () => {
    expect((await fetch(`${process.env.TEST_API_URL}/health`)).status).toBe(
      200,
    );
    expect((await fetch(`${process.env.TEST_API_URL}/ready`)).status).toBe(200);
    const docs = (await (
      await fetch(`${process.env.TEST_API_URL}/docs-json`)
    ).json()) as any;
    expect(docs.paths['/api/v1/bookings'].post.requestBody).toBeDefined();
    expect(
      docs.paths['/api/v1/auth/register'].post.requestBody.content[
        'application/json'
      ].schema,
    ).toBeDefined();
  });
  it('authenticates real credentials without exposing hashes', async () => {
    const login = await api('POST', '/auth/login', {
      email: customer.user.email,
      password: 'StrongPassword!123',
    });
    expect(login.status).toBe(200);
    expect(
      (await api('GET', '/auth/me', undefined, login.body.accessToken)).body
        .email,
    ).toBe(customer.user.email);
    expect(JSON.stringify(login.body)).not.toContain('password_hash');
    const wrong = await api('POST', '/auth/login', {
      email: customer.user.email,
      password: 'WrongPassword!123',
    });
    const unknown = await api('POST', '/auth/login', {
      email: 'missing@example.com',
      password: 'WrongPassword!123',
    });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.code).toBe(unknown.body.code);
  });
  it('protects private endpoints and rejects unknown fields and null values', async () => {
    expect((await api('GET', '/bookings')).status).toBe(401);
    const invalid = await api(
      'POST',
      `/organisations/${orgId}/resources`,
      { name: 'Invalid', timezone: 'Mars/Olympus', role: 'ADMIN' },
      manager.accessToken,
    );
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('VALIDATION_ERROR');
    expect(invalid.headers.get('x-request-id')).toBeTruthy();
    expect(
      (
        await api(
          'POST',
          `/organisations/${orgId}/resources`,
          { name: null, timezone: 'UTC' },
          manager.accessToken,
        )
      ).status,
    ).toBe(400);
  });
  it('enforces tenant isolation and staff assignments', async () => {
    const id = await resource();
    expect(
      (
        await api(
          'GET',
          `/organisations/${orgId}/resources/${id}`,
          undefined,
          outsider.accessToken,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await api(
          'GET',
          `/organisations/${orgId}/resources/${id}`,
          undefined,
          staff.accessToken,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await api(
          'POST',
          `/organisations/${orgId}/resources/${id}/assignments`,
          { userId: staff.user.id },
          manager.accessToken,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await api(
          'GET',
          `/organisations/${orgId}/resources/${id}`,
          undefined,
          staff.accessToken,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await api(
          'PATCH',
          `/organisations/${orgId}/resources/${id}`,
          { capacity: 10 },
          staff.accessToken,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await api(
          'DELETE',
          `/organisations/${orgId}/members/${manager.user.id}`,
          undefined,
          manager.accessToken,
        )
      ).body.code,
    ).toBe('LAST_MANAGER');
  });
  it('returns slots with time-zone context', async () => {
    const id = await resource();
    const result = await api(
      'GET',
      `/public/resources/${id}/availability?date=${at(9).slice(0, 10)}&durationMinutes=60`,
    );
    expect(result.status).toBe(200);
    expect(result.body.advisory).toBe(true);
    expect(result.body.timezone).toBe('UTC');
    expect(result.body.slots.some((s: any) => s.startAt === at(9))).toBe(true);
  });
  it('requires idempotency and replays one durable booking', async () => {
    const id = await resource(),
      body = bookingInput(id),
      key = randomUUID();
    expect(
      (await api('POST', '/bookings', body, customer.accessToken)).body.code,
    ).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const [first, second] = await Promise.all([
      book(body, customer, key),
      book(body, customer, key),
    ]);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.id).toBe(second.body.id);
    expect(
      (
        await database.query(
          'SELECT count(*)::int AS count FROM bookings WHERE resource_id=$1',
          [id],
        )
      ).rows[0].count,
    ).toBe(1);
    expect(
      (await book(bookingInput(id, 10, 11), customer, key)).body.code,
    ).toBe('IDEMPOTENCY_KEY_REUSED');
  });
  it('allows exactly one of simultaneous exclusive bookings', async () => {
    const id = await resource();
    const results = await Promise.all([
      book(bookingInput(id)),
      book(bookingInput(id)),
    ]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    const conflict = results.find((r) => r.status === 409)!;
    expect(conflict.body.code).toBe('SLOT_UNAVAILABLE');
    expect(conflict.body.alternatives.length).toBeGreaterThan(0);
    expect(JSON.stringify(conflict.body)).not.toContain(customer.user.email);
  });
  it('enforces capacity under simultaneous pooled transactions', async () => {
    const id = await resource({ capacity: 3 });
    const results = await Promise.all(
      Array.from({ length: 6 }, () => book(bookingInput(id))),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(results.filter((r) => r.status === 409)).toHaveLength(3);
  });
  it('uses peak occupancy rather than summing sequential bookings', async () => {
    const id = await resource({ capacity: 3 });
    expect((await book(bookingInput(id, 9, 10, { quantity: 2 }))).status).toBe(
      201,
    );
    expect((await book(bookingInput(id, 10, 11, { quantity: 2 }))).status).toBe(
      201,
    );
    expect((await book(bookingInput(id, 9, 11))).status).toBe(201);
    expect((await book(bookingInput(id, 9, 11))).status).toBe(409);
  });
  it('allows adjacent reservations and respects cleanup buffers', async () => {
    const id = await resource();
    expect((await book(bookingInput(id))).status).toBe(201);
    expect((await book(bookingInput(id, 10, 11))).status).toBe(201);
    const buffered = await resource({ bufferAfterMinutes: 30 });
    expect((await book(bookingInput(buffered))).status).toBe(201);
    expect((await book(bookingInput(buffered, 10, 11))).status).toBe(409);
  });
  it('preserves the original reservation when rescheduling fails', async () => {
    const id = await resource(),
      original = await book(bookingInput(id));
    await book(bookingInput(id, 11, 12));
    expect(
      (
        await api(
          'PATCH',
          `/bookings/${original.body.id}/reschedule`,
          { startAt: at(11), endAt: at(12), version: 1 },
          customer.accessToken,
        )
      ).status,
    ).toBe(409);
    const unchanged = await api(
      'GET',
      `/bookings/${original.body.id}`,
      undefined,
      customer.accessToken,
    );
    expect(unchanged.body.startAt).toBe(at(9));
    expect(unchanged.body.version).toBe(1);
  });
  it('reschedules atomically and rejects stale edits', async () => {
    const id = await resource(),
      created = await book(bookingInput(id));
    const moved = await api(
      'PATCH',
      `/bookings/${created.body.id}/reschedule`,
      { startAt: at(11), endAt: at(12), version: 1 },
      customer.accessToken,
    );
    expect(moved.status).toBe(200);
    expect(moved.body.version).toBe(2);
    expect((await book(bookingInput(id))).status).toBe(201);
    expect(
      (
        await api(
          'PATCH',
          `/bookings/${created.body.id}/cancel`,
          { version: 1 },
          customer.accessToken,
        )
      ).body.code,
    ).toBe('VERSION_CONFLICT');
  });
  it('releases cancellations, records history, and protects customer details', async () => {
    const id = await resource(),
      created = await book(bookingInput(id));
    expect(
      (
        await api(
          'PATCH',
          `/bookings/${created.body.id}/cancel`,
          { version: 1, reason: 'Changed plans' },
          customer.accessToken,
        )
      ).status,
    ).toBe(200);
    expect((await book(bookingInput(id))).status).toBe(201);
    expect(
      (
        await api(
          'GET',
          `/bookings/${created.body.id}`,
          undefined,
          customer.accessToken,
        )
      ).body.events.some((e: any) => e.action === 'booking.cancelled'),
    ).toBe(true);
    expect(
      (
        await api(
          'GET',
          `/bookings/${created.body.id}`,
          undefined,
          outsider.accessToken,
        )
      ).status,
    ).toBe(404);
  });
  it('requires a separate capability token for guest management', async () => {
    const id = await resource(),
      created = await book(
        bookingInput(id, 9, 10, {
          customer: { name: 'Guest', email: 'guest@example.com' },
        }),
        null,
      );
    expect(created.status).toBe(201);
    expect(created.body.managementToken).toBeTruthy();
    const path = `/public/bookings/${created.body.id}`;
    expect((await api('GET', path)).status).toBe(404);
    expect(
      (
        await api('GET', path, undefined, undefined, {
          'X-Booking-Token': created.body.reference,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await api('GET', path, undefined, undefined, {
          'X-Booking-Token': created.body.managementToken,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await api('PATCH', `${path}/cancel`, { version: 1 }, undefined, {
          'X-Booking-Token': created.body.managementToken,
        })
      ).status,
    ).toBe(200);
  });
  it('holds capacity and confirms the hold atomically', async () => {
    const id = await resource(),
      held = await book(bookingInput(id), customer, randomUUID(), true);
    expect(held.body.status).toBe('HELD');
    expect((await book(bookingInput(id))).status).toBe(409);
    const confirmed = await api(
      'POST',
      `/bookings/${held.body.id}/confirm`,
      { version: 1 },
      customer.accessToken,
    );
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.status).toBe('CONFIRMED');
  });
  it('releases expired holds without a background worker', async () => {
    const id = await resource(),
      held = await book(bookingInput(id), customer, randomUUID(), true);
    await database.query(
      `UPDATE bookings SET hold_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1`,
      [held.body.id],
    );
    expect(
      (
        await api(
          'GET',
          `/bookings/${held.body.id}`,
          undefined,
          customer.accessToken,
        )
      ).body.status,
    ).toBe('EXPIRED');
    expect(
      (
        await api(
          'POST',
          `/bookings/${held.body.id}/confirm`,
          { version: 1 },
          customer.accessToken,
        )
      ).body.code,
    ).toBe('HOLD_EXPIRED');
    expect((await book(bookingInput(id))).status).toBe(201);
  });
  it('revalidates pending requests during concurrent approval', async () => {
    const id = await resource({ approvalRequired: true, pendingBlocks: false });
    const first = await book(bookingInput(id)),
      second = await book(bookingInput(id));
    expect(first.body.status).toBe('PENDING');
    expect(second.body.status).toBe('PENDING');
    const results = await Promise.all(
      [first, second].map((b) =>
        api(
          'PATCH',
          `/bookings/${b.body.id}/status`,
          { status: 'CONFIRMED', version: 1 },
          manager.accessToken,
        ),
      ),
    );
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
  });
  it('enforces lifecycle, deadlines, capacity reductions and maintenance conflicts', async () => {
    const id = await resource({
        capacity: 3,
        cancellationNoticeMinutes: 10000,
      }),
      created = await book(bookingInput(id, 9, 10, { quantity: 3 }));
    expect(
      (
        await api(
          'PATCH',
          `/bookings/${created.body.id}/status`,
          { status: 'COMPLETED', version: 1 },
          manager.accessToken,
        )
      ).body.code,
    ).toBe('BOOKING_POLICY_VIOLATION');
    expect(
      (
        await api(
          'PATCH',
          `/bookings/${created.body.id}/cancel`,
          { version: 1 },
          customer.accessToken,
        )
      ).body.code,
    ).toBe('BOOKING_POLICY_VIOLATION');
    expect(
      (
        await api(
          'PATCH',
          `/organisations/${orgId}/resources/${id}`,
          { capacity: 2 },
          manager.accessToken,
        )
      ).body.code,
    ).toBe('EXISTING_BOOKINGS_AFFECTED');
    expect(
      (
        await api(
          'POST',
          `/organisations/${orgId}/resources/${id}/availability/blocks`,
          { startAt: at(9), endAt: at(10) },
          manager.accessToken,
        )
      ).body.code,
    ).toBe('EXISTING_BOOKINGS_AFFECTED');
  });
  it('honours closures and private resource access', async () => {
    const id = await resource();
    expect(
      (
        await api(
          'POST',
          `/organisations/${orgId}/resources/${id}/availability/exceptions`,
          { date: at(9).slice(0, 10), kind: 'CLOSED' },
          manager.accessToken,
        )
      ).status,
    ).toBe(201);
    expect((await book(bookingInput(id))).status).toBe(409);
    const privateId = await resource({ public: false });
    expect((await book(bookingInput(privateId))).status).toBe(404);
    expect((await book(bookingInput(privateId), manager)).status).toBe(201);
  });
  it('paginates private booking lists', async () => {
    const result = await api(
      'GET',
      '/bookings?limit=1',
      undefined,
      customer.accessToken,
    );
    expect(result.status).toBe(200);
    expect(result.body.data).toHaveLength(1);
    expect(result.body.nextCursor).toBeTruthy();
    const next = await api(
      'GET',
      `/bookings?limit=1&after=${result.body.nextCursor}`,
      undefined,
      customer.accessToken,
    );
    expect(next.body.data[0].id).not.toBe(result.body.data[0].id);
    expect(
      (await api('GET', '/bookings', undefined, outsider.accessToken)).body
        .data,
    ).toEqual([]);
  });
  it('scopes calendar, reports and audit data to the organisation', async () => {
    const path = `/calendar?organisationId=${orgId}&from=${at(0)}&to=${at(23)}`;
    expect(
      (await api('GET', path, undefined, manager.accessToken)).body.data.length,
    ).toBeGreaterThan(0);
    expect(
      (await api('GET', path, undefined, outsider.accessToken)).status,
    ).toBe(404);
    const reports = await api(
      'GET',
      `/organisations/${orgId}/reports/bookings?from=${at(0)}&to=${at(23)}`,
      undefined,
      manager.accessToken,
    );
    expect(reports.status).toBe(200);
    expect(reports.body.totalBookings).toBeGreaterThan(0);
    expect(
      (
        await api(
          'GET',
          `/organisations/${orgId}/audit?limit=1`,
          undefined,
          manager.accessToken,
        )
      ).body.data,
    ).toHaveLength(1);
  });
  it('delivers durable notifications and saves reminder preferences', async () => {
    const id = await resource(),
      created = await book(bookingInput(id));
    const sent = await eventually(
      async () =>
        (
          await database.query(
            `SELECT status FROM notifications WHERE booking_id=$1 AND event_type='booking.confirmed'`,
            [created.body.id],
          )
        ).rows,
      (rows) => rows.length > 0 && rows.every((row) => row.status === 'SENT'),
    );
    expect(sent.length).toBeGreaterThan(0);
    expect(
      (
        await database.query(
          `SELECT count(*)::int AS count FROM notifications WHERE booking_id=$1 AND event_type LIKE 'reminder.%'`,
          [created.body.id],
        )
      ).rows[0].count,
    ).toBe(2);
    expect(
      (
        await api(
          'PATCH',
          '/notifications/preferences',
          { reminders: false },
          customer.accessToken,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await api(
          'GET',
          '/notifications/preferences',
          undefined,
          customer.accessToken,
        )
      ).body.reminders,
    ).toBe(false);
  });
  it('rotates refresh tokens and revokes the family on reuse', async () => {
    const login = await api('POST', '/auth/login', {
      email: outsider.user.email,
      password: 'StrongPassword!123',
    });
    const rotated = await api('POST', '/auth/refresh', {
      refreshToken: login.body.refreshToken,
    });
    expect(rotated.status).toBe(200);
    expect(
      (
        await api('POST', '/auth/refresh', {
          refreshToken: login.body.refreshToken,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await api('POST', '/auth/refresh', {
          refreshToken: rotated.body.refreshToken,
        })
      ).status,
    ).toBe(401);
  });
  it('verifies email using a single-use mailed token', async () => {
    const token = await emailToken(
      customer.user.email,
      'Verify your booking account',
    );
    expect((await api('POST', '/auth/verify-email', { token })).status).toBe(
      200,
    );
    expect((await api('POST', '/auth/verify-email', { token })).status).toBe(
      400,
    );
    expect(
      (await api('GET', '/auth/me', undefined, customer.accessToken)).body
        .emailVerified,
    ).toBe(true);
  });
  it('resets passwords and revokes previously issued access tokens', async () => {
    expect(
      (
        await api('POST', '/auth/forgot-password', {
          email: outsider.user.email,
        })
      ).status,
    ).toBe(202);
    const token = await emailToken(
      outsider.user.email,
      'Reset your booking account password',
    );
    expect(
      (
        await api('POST', '/auth/reset-password', {
          token,
          password: 'NewStrongPassword!123',
        })
      ).status,
    ).toBe(200);
    expect(
      (await api('GET', '/auth/me', undefined, outsider.accessToken)).status,
    ).toBe(401);
    const login = await api('POST', '/auth/login', {
      email: outsider.user.email,
      password: 'NewStrongPassword!123',
    });
    expect(login.status).toBe(200);
    expect(
      (await api('GET', '/auth/me', undefined, login.body.accessToken)).status,
    ).toBe(200);
    expect(
      (
        await api('POST', '/auth/reset-password', {
          token,
          password: 'AnotherStrongPassword!123',
        })
      ).status,
    ).toBe(400);
  });
  it('audits expired holds during maintenance and keeps audit history append-only', async () => {
    const id = await resource(),
      held = await book(bookingInput(id), customer, randomUUID(), true);
    await database.query(
      `UPDATE bookings SET hold_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1`,
      [held.body.id],
    );
    await promisify(execFile)(process.execPath, ['scripts/maintenance.mjs'], {
      windowsHide: true,
    });
    expect(
      (
        await database.query('SELECT status FROM bookings WHERE id=$1', [
          held.body.id,
        ])
      ).rows[0].status,
    ).toBe('EXPIRED');
    expect(
      (
        await database.query(
          `SELECT count(*)::int AS count FROM audit_events WHERE booking_id=$1 AND action='booking.expired'`,
          [held.body.id],
        )
      ).rows[0].count,
    ).toBe(1);
    await expect(
      database.query('DELETE FROM audit_events WHERE booking_id=$1', [
        held.body.id,
      ]),
    ).rejects.toThrow('append-only');
  });
  it('rate-limits credential guessing and sends Retry-After', async () => {
    const results = [];
    for (let i = 0; i < 11; i++)
      results.push(
        await api('POST', '/auth/login', {
          email: 'missing@example.com',
          password: 'WrongPassword!123',
        }),
      );
    expect(results[10].status).toBe(429);
    expect(results[10].headers.get('retry-after')).toBeTruthy();
  });
});
