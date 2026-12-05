# Booking & Scheduling Engine

A reusable NestJS backend for organisations that book people, rooms, equipment, or other resources. Written in TypeScript and compiled to JavaScript for Node.js. PostgreSQL is the source of truth for scheduling and reservations.

## Run locally

Requires Node.js 24+, npm, and PostgreSQL 18+ or Docker Compose.

```sh
npm ci
npm run setup
docker compose up -d --wait postgres
npm run migration:run
npm run start:dev
```

`setup` creates `.env` with a random signing secret and preserves any existing `.env`. The example database URL matches the local Compose service. Set `DATABASE_URL` yourself when using an existing PostgreSQL server. If you change the Compose database password, change `DATABASE_URL` to match.

On Windows, start Docker Desktop and wait for its engine to run before starting PostgreSQL (`docker desktop start` also works). `--wait` waits for the database health check before migrations run. `ECONNREFUSED` on `localhost:5432` means no PostgreSQL server is accepting connections there. Start the container, apply migrations, then restart the Nest dev server if it already exhausted its connection retries. Database files persist in the Compose volume across container restarts.

- API: `http://localhost:3000/api/v1`
- Swagger UI: `http://localhost:3000/docs`
- OpenAPI JSON: `http://localhost:3000/docs-json`
- Liveness: `http://localhost:3000/health`
- Database readiness: `http://localhost:3000/ready`
- Local email: `.eml` files under `var/mail/`; no external mail is sent in file mode.

Schema synchronisation is disabled. Run migrations before starting a release. The initial migration includes the package-owned outbox migrations, so no separate outbox setup is needed.

## Implemented scope

- Registration, login, email verification, password reset, short-lived access tokens, rotating refresh tokens, family revocation on reuse, and logout.
- Organisations, managers, staff memberships, resource assignments, and tenant-scoped access.
- Resource configuration: capacity, public/private access, approval, duration limits, slot interval, buffers, notice periods, booking horizon, cancellation window, and hold lifetime.
- Weekly working hours, date-specific opening/closure exceptions, maintenance blocks, and public or internal availability search.
- Account and guest bookings, temporary holds, confirmation, approval/rejection, atomic rescheduling, cancellation, completed and no-show states.
- Calendar queries, cursor pagination, booking history, append-only audit records, booking reports and scheduled utilisation.
- Durable email notifications and reminders through `@nestjs/outbox`, SMTP/file transports through `@nestjs/mail`, in-app notification history, and reminder preferences.
- Platform administration with explicit, audited, 30-minute organisation support grants.
- Shared PostgreSQL-backed request limits, strict Zod validation, consistent errors, request IDs, CORS allowlists, security headers, health checks, and container packaging.

The selected MVP reserves **one resource per booking**, with an integer quantity against its capacity. A resource's allowed duration range replaces a separate service catalogue for this release. Payments, recurring bookings, external calendar synchronisation, multi-resource bundles and public marketplaces remain extensions, as described in the source specification.

## First booking

Use Swagger's **Try it out**, or the example below in PowerShell. Replace the example dates with a future date inside the resource's booking horizon.

```powershell
$api = 'http://localhost:3000/api/v1'
$account = Invoke-RestMethod -Method Post -Uri "$api/auth/register" -ContentType 'application/json' -Body (@{
  name = 'Example Manager'; email = 'manager@example.com'; password = 'A-strong-password-123!'
} | ConvertTo-Json)
$headers = @{ Authorization = "Bearer $($account.accessToken)" }

$org = Invoke-RestMethod -Method Post -Uri "$api/organisations" -Headers $headers -ContentType 'application/json' -Body (@{
  name = 'Example Organisation'; slug = 'example-organisation'; timezone = 'Africa/Lagos'
} | ConvertTo-Json)

$resource = Invoke-RestMethod -Method Post -Uri "$api/organisations/$($org.id)/resources" -Headers $headers -ContentType 'application/json' -Body (@{
  name = 'Meeting Room'; timezone = 'Africa/Lagos'; capacity = 1
} | ConvertTo-Json)

$rules = 1..7 | ForEach-Object { @{ weekday = $_; startMinute = 540; endMinute = 1020 } }
Invoke-RestMethod -Method Put -Uri "$api/organisations/$($org.id)/resources/$($resource.id)/availability/rules" -Headers $headers -ContentType 'application/json' -Body (@{ rules = @($rules) } | ConvertTo-Json -Depth 5)

$date = (Get-Date).AddDays(2).ToString('yyyy-MM-dd')
$availability = Invoke-RestMethod -Uri "$api/public/resources/$($resource.id)/availability?date=$date&durationMinutes=60"
$slot = $availability.slots[0]
$bookingHeaders = $headers.Clone()
$bookingHeaders['Idempotency-Key'] = [guid]::NewGuid().ToString()
$booking = Invoke-RestMethod -Method Post -Uri "$api/bookings" -Headers $bookingHeaders -ContentType 'application/json' -Body (@{
  resourceId = $resource.id; startAt = $slot.startAt; endAt = $slot.endAt; quantity = 1
} | ConvertTo-Json)
$booking
```

For guest bookings, omit `Authorization` and supply `customer: { name, email }`. The creation response includes `managementToken`; keep it private and send it as `X-Booking-Token` to `/public/bookings/:id` and its management actions. The booking reference alone grants no access. Guest links expire 30 days after the booking ends. Links put the capability in the URL fragment; the frontend should read it and use the header. Rotating `JWT_SECRET` invalidates both access tokens and guest links.

For account bookings, customer details come from the signed-in account. Only assigned staff/managers can submit a different customer. Add an already-registered team member with `POST /organisations/:id/members`, then assign staff to a resource using its `/assignments` endpoint.

## Scheduling contract

1. Every booking/hold creation, approval, cancellation, confirmation and reschedule locks the **resource row** in a PostgreSQL transaction. Schedule edits, maintenance blocks and capacity changes use the same lock. Applications writing directly to these tables must follow this protocol too.
2. Holds and bookings share the `bookings` table and the same capacity calculation. Confirmed bookings and unexpired holds block capacity. Completed/no-show bookings retain their effective interval through any remaining cleanup buffer; past intervals naturally stop blocking. Pending requests block according to the policy snapshotted when they are created.
3. Intervals are half-open: `[start, end)`. Adjacent bookings are allowed unless buffers overlap. Capacity is the **peak simultaneous reserved quantity**, rather than the sum of all bookings touching a long interval.
4. Effective reservation intervals include preparation and cleanup buffers. Both the booking and its buffers must fit open hours. Working intervals use ISO weekdays, Monday `1` through Sunday `7`, and minute offsets from midnight. `1440` means the following midnight. Split an overnight opening across two weekdays.
5. A date exception replaces weekly hours for that date. `CLOSED` has no intervals; `OPEN` supplies replacement intervals. Maintenance blocks subtract availability and cannot overlap existing blocking reservations.
6. Store instants as `timestamptz`, accept ISO timestamps with explicit offsets, and retain IANA resource time zones. Durations are elapsed minutes. Missing local minutes at daylight-saving transitions generate no slots; repeated minutes generate separate UTC slots with distinct display offsets.
7. Start times align to the resource's slot interval measured from local midnight. Minimum notice applies to the start; the booking must end within the booking horizon. Availability results are advisory; writes revalidate inside the lock.
8. Rescheduling updates the same booking atomically. Failure rolls back the entire transaction, preserving the original reservation. Approval rules apply again to a moved booking.
9. Existing booking buffers and blocking policy are retained when resource settings change. Weekly/date schedule edits preserve existing reservations and report that policy in their response. Capacity reductions below current reserved quantities are rejected. Deactivation stops new bookings and preserves history.
10. Creation requires `Idempotency-Key` containing 16-128 letters, digits, hyphens or underscores; generate a fresh UUID per attempt and reuse it for retries. Keys are scoped to caller identity and create/hold operation. The payload fingerprint, creation response snapshot and booking commit together. A replay returns that snapshot plus `replayed: true`; fetch the booking for its current state. A changed payload with the same key returns `409 IDEMPOTENCY_KEY_REUSED`. Keys remain stored with booking history.
11. Mutations require the current `version`. Stale changes return `409 VERSION_CONFLICT`. Customers can cancel or reschedule future bookings before the cancellation deadline. Staff may waive that notice window; nobody can cancel/reschedule an already-started booking or bypass capacity validation.

| Current state                                    | Allowed next states                      | Actor                                            |
| ------------------------------------------------ | ---------------------------------------- | ------------------------------------------------ |
| HELD                                             | CONFIRMED or PENDING, CANCELLED, EXPIRED | Owner/staff; expiry is automatic                 |
| PENDING                                          | CONFIRMED, REJECTED, CANCELLED           | Staff approve/reject; owner/staff cancel         |
| CONFIRMED                                        | CANCELLED, COMPLETED, NO_SHOW            | Owner/staff cancel; staff finalise after the end |
| CANCELLED, REJECTED, COMPLETED, NO_SHOW, EXPIRED | Terminal                                 | No further transition                            |

Expired holds stop blocking immediately even when maintenance is unavailable. Reads expose them as `EXPIRED`. Run `npm run maintenance` every minute through the hosting scheduler to persist expiry transitions, append audit records and clean expired authentication/rate-limit/support records. It locks resources and can run safely on several instances. It processes up to 200 resources per run; increase invocation frequency if expiry volume requires it.

## API map

All application routes below begin with `/api/v1`; Swagger describes individual parameters and request schemas.

| Area               | Routes                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Authentication     | `POST /auth/register`, `/login`, `/refresh`, `/logout`, `/verify-email`, `/verification`, `/forgot-password`, `/reset-password`; `GET /auth/me`        |
| Organisations/team | `GET/POST /organisations`; `PATCH /organisations/:id`; list/add/update/remove `/organisations/:id/members`; `GET /organisations/:id/audit`             |
| Resources          | `GET/POST /organisations/:organisationId/resources`; `GET/PATCH /:resourceId`; assign/remove staff with `/:resourceId/assignments`                     |
| Availability       | Resource `/:id/availability`, `/:id/schedule`, `PUT /:id/availability/rules`, add/remove `/:id/availability/exceptions` and `/:id/availability/blocks` |
| Public discovery   | `GET /public/organisations/:slug/resources`; `GET /public/resources/:id`; `GET /public/resources/:id/availability`                                     |
| Bookings           | `POST/GET /bookings`; `POST /bookings/holds`; `GET /bookings/:id`; `PATCH /:id/reschedule`, `/:id/cancel`, `/:id/status`; `POST /:id/confirm`          |
| Guest management   | `GET /public/bookings/:id`; `PATCH /:id/reschedule`, `/:id/cancel`; `POST /:id/confirm` with `X-Booking-Token`                                         |
| Calendar/reports   | `GET /calendar`; `GET /organisations/:id/reports/bookings`                                                                                             |
| Notifications      | `GET /notifications`; `GET/PATCH /notifications/preferences`; `GET /organisations/:id/notifications`                                                   |
| Platform           | `GET /admin/users`, `/admin/organisations`, `/admin/audit`; `POST /admin/support-access`; `PATCH /admin/users/:id`                                     |

Lists return `{ data, nextCursor }`. Pagination uses `limit` (1-100) and `after`. Calendar ranges are limited to 31 days, report ranges to 93 days, and availability searches to 7 days. Reports require a resource filter when the visible resource count exceeds 200. Scheduled utilisation divides confirmed/completed/no-show quantity-minutes by current schedule capacity-minutes; it is not a historical accounting measure and may exceed 100% after schedule edits.

Errors return `{ success: false, code, message, requestId }`, with additional safe details when appropriate. Booking conflicts include a reason code and alternative slots. Another customer's identity is never included. Passwords, hashes, tokens and database errors are excluded from public error responses.

## Modules and persistence

```text
src/auth/             Password sign-in, token stores, verification and recovery
src/organisations/    Tenancy, memberships, assignments and record permissions
src/resources/        Resource settings, schedules, exceptions and blocks
src/scheduling/       Pure availability/capacity engine and scheduling queries
src/bookings/         Booking lifecycle and atomic reservation transactions
src/notifications/    Durable events, mail delivery, reminder preferences/history
src/reports/          Booking metrics and schedule utilisation
src/admin/            Platform permissions and audited temporary support access
src/database/         Typed database records, TypeORM connection and migrations
src/config/           Environment validation, HTTP setup and shared rate limiting
src/health/           Liveness and readiness
```

TypeORM manages the PostgreSQL connection pool and transactions. Parameterised SQL is intentional for resource locks, aggregate capacity queries and atomic conditional token writes. Controllers only handle HTTP inputs and delegate to services. Database foreign keys prevent bookings/resources from mixing organisation IDs. Audit tables reject updates and deletes with database triggers.

```mermaid
erDiagram
  USERS ||--o{ MEMBERSHIPS : joins
  ORGANISATIONS ||--o{ MEMBERSHIPS : has
  ORGANISATIONS ||--o{ RESOURCES : owns
  RESOURCES ||--o{ RESOURCE_ASSIGNMENTS : assigns
  USERS ||--o{ RESOURCE_ASSIGNMENTS : works
  RESOURCES ||--o{ AVAILABILITY_RULES : opens
  RESOURCES ||--o{ AVAILABILITY_EXCEPTIONS : overrides
  RESOURCES ||--o{ RESOURCE_BLOCKS : blocks
  RESOURCES ||--o{ BOOKINGS : reserves
  USERS o|--o{ BOOKINGS : books
  BOOKINGS ||--o{ AUDIT_EVENTS : records
  BOOKINGS ||--o{ NOTIFICATIONS : announces
```

## Notifications and reliability

Booking changes, notification records and outbox messages commit in the same transaction. Failed email delivery never rolls back a committed booking. Outbox workers retry up to 12 times with backoff and retain dead letters in `nest_outbox.dead_letters`. Operational notification history exposes failed deliveries; use the package's outbox tooling to inspect and requeue dead letters after fixing a provider issue.

Confirmed bookings schedule customer reminders 24 hours and 1 hour before their start when those times are still in the future. Reminders recheck booking status/version and preferences when delivered. Rescheduled/cancelled reminders are suppressed. Delayed reminder messages have their own ordering keys, so they cannot delay cancellation notices. Superseded reminders are recorded as processed with an explanatory `failureReason`.

Delivery is at least once. Message IDs are stable across retries; SMTP cannot guarantee exactly-once delivery if a provider accepts a message and the process crashes before recording success. Use provider-level deduplication when that guarantee is required. Treat local `.eml` files as sensitive because verification/reset links and guest capabilities appear in email.

## Verification

```sh
npm run build
npm run lint
npm test -- --runInBand
npm run test:e2e
npm run test:production
npm audit --omit=dev
```

The end-to-end runner starts an isolated native PostgreSQL server and the compiled HTTP application, applies real migrations, runs Jest, and stops both. It preserves diagnostics under ignored `tmp/booking-e2e-*`. The production run sets `NODE_ENV=production` and sends through real SMTP to a loopback test receiver, with no external delivery. Alternatively, set `TEST_DATABASE_URL` to a dedicated test database; the runner migrates and modifies that database, so never point it at production. Root-only Linux containers should provide a test database externally rather than changing host users for the embedded server.

Tests cover concurrent exclusive/capacity reservations, idempotency, holds/expiry, pending approval races, rollback-safe rescheduling, buffers, time zones/DST, guest tokens, tenant isolation, staff assignments, append-only audits, authentication, single-use email links, password reset, refresh reuse, notification delivery, reports, rate limits and platform support permissions.

## Deployment

Build the Docker image with `docker build -t booking-api .`. Supply `DATABASE_URL`, a stable random `JWT_SECRET`, `NODE_ENV=production`, frontend/CORS URLs, and SMTP settings through your deployment's secret/environment configuration. Production startup rejects file email delivery. Run `npm run migration:deploy` once as a release job against the compiled image, then run `node dist/main.js`. The image runs as a non-root user and includes the maintenance and administrator provisioning commands.

Provision a platform administrator explicitly after an account is registered:

```sh
npm run build
npm run admin:grant -- operator@example.com
```

Registration never grants platform privileges. Platform admins receive no automatic organisation access: request `/admin/support-access` with an organisation ID and a meaningful support reason. Grants expire after 30 minutes; actions continue to use the normal scheduling engine and audit trail.

Run maintenance every minute, configure automated database backups and test restoration, alert on failed notification/dead-letter growth, and decide the retention period for customer data and audit history before public launch. Use a restricted runtime database role and a separate migration role. Behind a known single reverse proxy, set `TRUST_PROXY=true`; otherwise leave it false. CORS uses the explicit comma-separated allowlist in `CORS_ORIGINS`.

Rate-limit counters and authentication state are shared in PostgreSQL, so API instances do not depend on local memory for correctness. Access tokens last 15 minutes. Logout revokes the refresh family; access tokens normally remain valid until expiry. Password reset and administrative deactivation increment a database token version and invalidate earlier access tokens immediately.

For NestJS Observe telemetry, run `npx @nestjs/observe link` in this project and approve the browser flow. It installs/wires the SDK and writes the keys; no Observe credentials are included in the repository. A useful trace rule is: `POST /bookings` performs no SMTP calls; mail is delivered by outbox workers.
