# Clinic web apps

## Run locally

Use Node 24 and Docker Desktop with Linux containers. From the repository root run the following commands.

```sh
npm ci
npm run build:web
npm run demo
```

Open [dashboard login](http://localhost:4200/login), then select **دخول العيادة التجريبية** or switch to English and select **Explore the demo clinic**. Open [clinic booking](http://localhost:4201/demo) on the same machine. Pick tomorrow if today is full. The [marketing site](http://localhost:4202/) accepts demo requests. The [owner console](http://localhost:4203/login) uses a separate login. See [platform setup](PLATFORM.md). The marketing homepage uses request-time SSR to serve current plan prices with a five-minute API cache. Privacy and terms are prerendered.

The [demo API in Swagger](http://127.0.0.1:4300/swagger/) shares this data. Paste the entire local file `.local/web-swagger-login.json` into the login endpoint, execute, and authorize with the accessToken value. The earlier standalone Swagger instance on port 3000 uses a different database. The browser UIs require the localhost URLs above for origin checks.

Use only synthetic data. The demo has a one-click administrator session accessible to other local users. Keep it on loopback. Do not publish its ports or commit the generated credentials under `.local`. The Compose project is `clinic-web-demo` with Postgres on 55434 and Redis on 56381. The launcher creates its initial sample appointments once and preserves changes between starts. Ctrl+C stops a foreground demo. The database and Redis containers persist. Keep the matching credentials with the volume.

## Implementation

- Angular standalone apps share design tokens, self-hosted IBM Plex fonts, Material progress indicators, Transloco dictionaries, HTTP utilities, date formatting and session logic. The HTML design was a visual reference. Its scripts are absent from the apps.
- The patient app uses server rendering for clinic details with browser hydration. Public clinic profiles have a 30-second server cache. Signed appointment and waitlist details load in the browser. The server transfers only the public clinic profile. The staff app uses lazy routes. Calendar days follow the clinic timezone. Money uses integer piasters.
- The API enforces roles. Staff access tokens stay in memory. The refresh cookie is HTTP-only. Concurrent renewals share one request. Only the selected language is stored in a preference cookie. A paired TV keeps its revocable device credential in IndexedDB. Avoid logging request URLs at the ingress for token routes and streams.
- The service worker caches static files. The current staff session retains today's appointments in memory for short outages and clears them on logout. A full offline reload cannot restore patient details. Writes require connectivity.
- Rescheduling uses the backend transaction that releases the old appointment and books a replacement atomically. Abandoned holds expire on the server. Reminders are queued only. The worker and approved templates determine delivery. Configure a matching template for each offset before enabling it.
- The demo runs hold expiry, imports, exports, and attachment scans. Its private RustFS bucket listens on 59002, or 59001 during tests. Browser uploads are restricted to the local dashboard origin. On Windows the demo scans a temporary file with Microsoft Defender. Other systems need ClamAV on port 3310. Unverified uploads remain quarantined. The production worker always uses ClamAV.
- In the demo, the most recent invitation, password reset or MFA recovery email is saved to `.local/demo-inbox.json`. Keep that file private. Follow its link using the intended staff email. Outbound SMS and WhatsApp are not delivered by the demo.

## Integration and tests

Run `npm ci --prefix projects/openapi` before regenerating the API contract with `npm run openapi` and `npm run api:types`. The generator uses its own TypeScript peer version. The generated schema is committed separately from handwritten view models. Run `npm run typecheck`, `npm run lint`, `npm test` and `npm run build:web`.

For browser tests install Chromium with `npx playwright install chromium`, or point CHROMIUM at an existing Chromium executable. Run `npm run test:web` with demo ports free so Playwright starts the demo with test rate limits. Playwright runs a separate test project `clinic-web` using 55433 and 56380. It creates synthetic records and changes queue and billing data. Playwright bypasses the service worker to test the API directly.

## Hosting

Use `npm run web` after building or build `docker build -f infra/Dockerfile.web -t clinic-web .`. This serves the dashboard on 4200, public booking on 4201, marketing on 4202 and owner console on 4203 without the demo login. Supply a private HTTP API_ORIGIN, HTTPS DASHBOARD_BASE and PUBLIC_BASE origins, PUBLIC_SLUG, optional CLINIC_ID and the object storage FILE_ORIGIN at runtime. Set matching API origins, use TLS at the edge and preserve Host. Avoid buffering SSE. The public proxy forwards only public API paths. Apply per-client rate limiting at the edge. The API also applies its own limits to the proxy address.

The optional WEB_SENTRY_DSN enables limited error categories and public startup timing. The sender omits full URLs, free text, inputs, stack traces and identifiers from event content. Keep disabled until reviewed for the deployment. No telemetry provider was connected during local testing.

## Accounts, records and printing

- In Settings > Users, enter the new user's name, email and role, then select **Send invitation**. The single-use invitation is valid for 24 hours. The recipient sets a password using the link. If an invitation expires, the user can request a password reset.
- An administrator can select another active staff member and request MFA recovery. The 15-minute recovery link requires the user's existing password and a code from a replacement authenticator. The old factor remains active until the replacement is confirmed. Confirmation revokes refresh tokens and replaces the recovery codes. Existing access tokens may remain valid for up to 15 minutes.
- Configure RESET_DELIVERY_URL and RESET_DELIVERY_SECRET on the API. The HTTPS delivery service receives email, clinicId and link as JSON with bearer authentication. Only the demo uses the private local inbox. No credentials are required to test the demo.
- In a visit, **Edit medical history** updates allergies and chronic conditions separately from the individual visit draft. These fields are only available through clinical permissions. The most recent prior visit diagnosis is displayed when available.
- Settings > Clinic supports a hosted logo URL or a local JPEG, PNG or WebP file up to 5 MB. Uploads are resized to 192 pixels and re-encoded as WebP. Doctor portraits use the same process. Print settings select A5 or 80 mm separately for prescriptions and receipts. The reception QR poster uses A4.
- When using optional Turnstile protection, set TURNSTILE_SITE_KEY on the web server and TURNSTILE_SECRET on the API together. The booking app loads the widget only for protected clinic submissions. Keep both unset for local development.
- Production storage must accept signed PUT requests from the dashboard origin, including Content-Type and If-None-Match. Make the bucket private and restrict CORS to the dashboard. Configure FILE_ORIGIN to match the origin in signed URLs.

## Verification and release

The local suite exercises Arabic keyboard booking, English rescheduling, contention, expiry, refresh, role guards, account recovery, history, billing, PDF generation, a 5,000-row Excel import, ZIP export, TV pairing and logo uploads. The scanned attachment test runs on Windows with Defender. The browser-test database retains synthetic records, including imported rows. The demo and test Compose projects use separate volumes.

Before production, validate live messaging, account email, storage permissions, ClamAV, optional Turnstile and telemetry with deployment credentials. Check print margins on the intended devices and run a screen-reader walkthrough. Follow the [release checklist](SECURITY_CHECKLIST.md).
