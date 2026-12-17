# Training Management API (backend)

Express + Mongoose API for the Nahda CS internship programme: companies, opportunities, applications and offers, interviews, online exams, placements, sessions with QR/GPS attendance, tasks and daily reports, evaluations, final projects with certificates, chat, notifications, KPIs, CSV exports and an audit log.

## Setup

```
npm install
cp .env.example .env     # fill in secrets and ADMIN_ACCOUNT / ADMIN_PASSWORD
npm start
npm test
```

Required in production: `JWT_SECRET`, `JWT_REFRESH_SECRET`, `QR_SECRET`, `DOWNLOAD_SECRET`, `MONGO_URI`. The app refuses to start in production without them.

## Layout

- `src/config` environment and scoring/admission settings
- `src/models` 31 Mongoose schemas
- `src/services` state machines, admission and seat reservation, attendance (QR, geofence), results, storage, certificates, notifications, mailer
- `src/controllers` one per domain
- `src/routes/index.js` the full route table, with role guards per route
- `src/jobs` scheduled jobs (absent marking, at-risk refresh, contract expiry, offer expiry, placement completion, audit archive). Each runs under a database lease.
- `src/services/wsServer.js` WebSocket endpoint for chat events
- `test/` unit tests for pure logic and an HTTP smoke test that needs no database

## Security model

- Access tokens are re-validated on every request: account status, password change time, and company contract status.
- Refresh tokens rotate; only their SHA-256 hash is stored.
- Company users never see other companies' records. Out-of-scope lookups return 404, not 403.
- Student contact details are released to a company only after College approval; national IDs are never returned to companies.
- Exam answers are never sent to students. Deadlines are enforced on the server; submission is atomic.
- Attendance requires a valid rotating QR (single use, replay-safe) and a location inside the geofence. Mock-location reports are rejected.
- Download links are HMAC-signed, expire after 10 minutes, and are bound to the requesting user.
- Audit log entries cannot be updated or deleted.
- Critical notifications cannot be switched off by users.

## Configuration added in this pass

- `RATE_LIMIT_STORE=mongo` shares rate-limit counters across instances (default `memory`, single instance only).
- `JOB_LOCK_TTL_MS` (default 10 minutes) is how long a job lease lasts if an instance crashes mid-run.
- `AUDIT_RETENTION_MONTHS` (default 84) sets when the monthly audit job reports old entries. Entries are never purged (SW-BR8).
- `SMTP_URL` sends email through `nodemailer`. Push needs `FCM_SERVICE_ACCOUNT_JSON_PATH` and `firebase-admin` (optional dependency).
- Chat events are pushed over WebSocket at `/api/ws` (auth by first message `{"type":"auth","token":"..."}`) and over SSE at `/api/realtime/stream`.
- Atomic student import needs a MongoDB replica set. Production refuses to run the import without one.

## Tests

- `npm test` runs unit, HTTP and integration tests. Database tests in `test/integration.test.js` run only when `MONGO_TEST_URI` is set (replica set URI).
- Run `npm install` first. `package-lock.json` must be regenerated for the new dependencies (`nodemailer`, `ws`, `firebase-admin`).

## Known limits (read before deploying)

- Real-time delivery is in-process. With several instances, put a broker (Redis pub/sub) behind `publish()`.
- Malware scanning is a webhook (`POST /api/materials/:id/scan-result`). Files stay `Pending` until a scanner reports `Clean`.
- Archived material bytes stay on disk and still count toward the company quota until retention is decided.
- Helmet-level headers are set manually in `middlewares/security.js`.
- Mentor tracks are free-text labels, not linked to opportunity track IDs.
- Database-level behaviour must be confirmed by running `npm run test:integration` against a replica set before release.

## Changelog: gaps closed against the 6-week plan

- **Final projects:** fixed team creation and membership checks, which did not match the stored member schema (students could not create or submit a team). Added `PATCH /api/teams/:id/members` (locked after the first milestone, Company Admin with reason), `POST /api/teams/:id/members/:studentId/adjustment` (±20%, justification required), `POST /api/final-projects/:id/milestones/:index/complete`, and server-computed rubric scoring via `rubricScores`.
- **Certificates:** verification now matches the issued number format and the `Valid`/`Revoked` statuses, returns `revokedAt`, and has its own rate limit. Issuance checks the correct status.
- **Tasks and grading:** task weights per placement cannot exceed 100%. Scores below 50% need written feedback. Changing a released grade needs a reason and notifies the student. Grades are locked once the result is with the College.
- **Results:** a result that was sent to the College cannot be recomputed.
- **Exports:** no more silent truncation at 50,000 rows. Larger exports are delivered as an emailed link.
- **Question bank:** `POST/GET /api/question-bank`; exams can copy questions with `bankQuestionIds`.
