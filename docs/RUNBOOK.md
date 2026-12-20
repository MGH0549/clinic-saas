# Operations

## Release

Build the image from the repository root. Run one migration job with DATABASE_URL_MIGRATE using an owner able to create extensions and operate the narrowly scoped security-definer lookups across forced RLS. The local Compose bootstrap user is a superuser. Keep this credential away from runtime processes. Production should separate bootstrap rights from normal schema ownership and assign explicit privileges to cross-tenant lookup owners.

Check a backup before migrations. Deploy compatible schema expansion first. Run `node packages/db/migrate.ts`, start the API and run `node apps/worker/src/main.ts` from the same image for the worker. Route traffic only after readiness. Migrate data before removing old columns in later releases. SQL files are forward-only. Roll back the image against compatible schema or recover an isolated backup before switching traffic. Do not run destructive down migrations against patient data.

Provide only role-specific secrets to each container. Terminate TLS at a trusted edge, limit requests there by client IP and normalized identifiers across replicas, restrict direct access, disable URL/body logging and use exact HTTPS frontend origins. Keep signing and encryption keys stable until a re-encryption procedure is tested. Avoid sending secrets or patient data to error trackers.

## Integrations

Create the private S3 bucket, allow only clinic object operations for the service identity, enforce TLS and encryption, disable public access and configure CORS for approved upload origins. Use an endpoint reachable by the client and API. The client must include the signed content type, length and If-None-Match header. Confirm after PUT. The scanner needs a reachable clamd service on CLAMAV_HOST port 3310. Downloads remain blocked until a clean copy exists. Apply a one-day lifecycle to exports and define retention for staged objects and import jobs.

Configure the WhatsApp Graph version, credentials and verification token. Subscribe the callback at `/webhooks/whatsapp`. Register approved template names per channel and locale through the admin API. Variable order is first name, clinic, doctor, date, time and link. Reminder buttons use Confirm and Cancel. Keep medical data out of all templates. SMS and password delivery need HTTPS adapters described in DECISIONS. Test with a staging number before enabling outbound traffic. TURNSTILE_SECRET enables the X-Turnstile-Token check for public clinic writes.

## Incidents and recovery

Check queue depth and age, provider errors, database pool utilization, booking conflicts and HTTP error rates. Alert for sustained 5xx increases, jobs older than five minutes, signature failures, unusual slot conflicts and failed backups. Redis outages degrade realtime updates and pause delivery. Booking remains transactional. Inspect scheduled_messages by status and time without printing contact information or link material. Review provider acceptance before replaying failed sends.

Configure encrypted database backups with point-in-time recovery, separate access controls, and versioned object snapshots. Record backup age and test recovery to an isolated database with outgoing messages disabled. Recreate runtime roles before restoring. Verify row counts, tenant policies, appointment exclusion, sample invoice totals and random clean file checksums. Measure data loss and elapsed recovery time, record sign-off, then dispose of test copies securely.

The local synthetic drill in infra/smoke.mjs runs pg_dump and pg_restore inside the test database container. It checks one synthetic patient and forced RLS after restore. This exercise does not cover encrypted backups, object storage, key recovery or production recovery objectives.

## Local verification record

On 2026-12-18, the isolated Docker test started the API, worker, PostgreSQL 18 and Redis 8. Health and readiness passed. Both API instances received the same TV-safe event. The CSV import inserted 4,999 rows and returned row 5,001 as invalid. A private RustFS bucket accepted a signed upload, rejected the unsigned GET and served the clean download and ZIP export. The test simulated the clamd response. A custom-format dump restored into the separate recovery database. The synthetic patient and forced RLS checks passed. The test project was torn down after verification.

Set a random METRICS_TOKEN of at least 32 characters to authorize bearer access to GET /metrics. It includes process HTTP counts and elapsed milliseconds, database connection counts and cross-clinic aggregate queue statistics. Configure SENTRY_DSN for sanitized HTTP 5xx events. The SMS delivery adapter can POST a JSON id and status to /webhooks/sms with X-Hub-Signature-256 computed over the raw body using SMS_WEBHOOK_SECRET. No live vendor callbacks were sent in the local verification.
