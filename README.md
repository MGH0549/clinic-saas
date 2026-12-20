# Clinic SaaS

## Platform update

Open the [marketing site](http://localhost:4202/) and [owner console](http://localhost:4203/login) after starting the demo. Run `npm run owner:code` for local credentials and MFA. See the [walkthrough, Swagger login and production settings](docs/PLATFORM.md).

## Dashboard and public booking

With Node 24 and Docker Desktop running, use `npm ci`, `npm run build:web` and `npm run demo`. Open the [staff dashboard](http://localhost:4200/login) and use the demo button, or try [patient booking](http://localhost:4201/demo). This demo has its own [Swagger UI](http://127.0.0.1:4300/swagger/) and synthetic records. See [frontend setup, tests and deployment](docs/FRONTEND_DECISIONS.md).

## API and worker

Fastify API and BullMQ worker for clinic booking, patient records and manual billing. This is a development build. See [release gates](docs/SECURITY_CHECKLIST.md) before handling real patient data.

## Try Swagger locally

With Node 24, Docker Desktop and dependencies installed, run `npm run swagger` and open [Swagger UI](http://127.0.0.1:3000/swagger/). The launcher uses a dedicated PostgreSQL volume and Redis instance on loopback ports 55432 and 56379. It starts the API on port 3000 with a synthetic clinic. It leaves the regular .env file alone.

1. Expand **auth** and select **POST /v1/auth/login**. Choose **Try it out**, replace the entire example body with the contents of `.local/swagger-login.json`, then select **Execute**.
2. Copy the accessToken value without quotes. Select **Authorize** and paste just the token. Swagger adds Bearer.
3. Try **GET /v1/me** or **GET /v1/clinic**. The public clinic slug is `demo`.

The launcher starts the API, PostgreSQL and Redis only. It omits the worker and external providers. Keep the generated files in .local private. Ctrl+C stops a foreground demo. The database persists between runs. Swagger UI is enabled only in development.

## Local startup

Install Node 24 and Docker Compose. From the repository root, run `npm ci`. Copy `.env.example` to `.env`. Generate separate random passwords for PostgreSQL, API and worker, and put the same values in the corresponding connection URLs. Set a JWT secret with at least 32 random bytes. Set separate object storage credentials. Use URL-safe values or percent-encode passwords in URLs.

```sh
docker compose --env-file .env -f infra/compose.yml up -d
npm run migrate
npm run provision
npm start
```

Provisioning requires CLINIC_NAME, CLINIC_SLUG, ADMIN_EMAIL and ADMIN_PASSWORD in the command environment. Use a unique password of at least 12 characters. Remove these values after provisioning. Keep the printed clinic ID. Start `npm run worker` separately. Set up a private S3 bucket and a ClamAV daemon as described in the [runbook](docs/RUNBOOK.md).

Check `/healthz` for process health and `/readyz` for PostgreSQL and Redis connectivity. The [OpenAPI document](docs/openapi.json) lists HTTP endpoints. For staff login POST an object containing clinicId, email, password and optional code to `/v1/auth/login`. Send accessToken in a bearer header. Refresh requires the secure cookie, matching Origin and X-Requested-With. Use HTTPS for browser clients.

Admin setup proceeds through doctors, schedules, services and approved templates. Fetch public clinic data by slug. Use doctorId, serviceId, from and to for availability. Pass the selected startsAt with those IDs to holds. Send holdId, holdSecret and patient with name and phone to appointments. Retain the one-time manageToken privately and avoid logging URLs.

## Verification

- `npm run typecheck`, `npm run lint`, `npm test` and `npm audit` check code and dependencies. Tests start temporary PostgreSQL and need port 55783 free.
- Set CLINIC_LOAD=1 for the integration test to issue 3,000 loopback requests at 100 per second. This uses a repeated public availability query and raises the test IP limit. The script fails at p95 of 300 ms or higher or any non-2xx response.
- `npm run codegen` regenerates Kysely types from a temporary database. `npm run openapi` updates the API description.
- `docker build -t clinic-api:local -f infra/Dockerfile .` followed by `node infra/smoke.mjs` runs isolated health, realtime and synthetic restore checks. It creates a uniquely named Compose project and removes its containers and test volumes afterward.

See [implementation decisions](docs/DECISIONS.md) for contracts and assumptions.
