# Release gates

Use synthetic data until all applicable checks pass.

- [x] Run migrations on a new UTF-8 cluster and check forced RLS for tenant tables.
- [x] Exercise staff login, refresh rotation and family revocation on replay.
- [x] Verify a booking race with 50 requests and validate Cairo DST behavior.
- [x] Reject unsigned WhatsApp callbacks and deduplicate signed replies.
- [x] Verify manual payment math, gapless numbering and closing locks.
- [ ] Finish role, invalid-input, multi-tenant write and response contract coverage for every route. Measure service coverage.
- [ ] Verify production TLS termination, proxy headers, CORS, session handling, MFA recovery, key rotation and rate limits across replicas.
- [ ] Validate vendor templates, consent rules, fallback SMS, password delivery, read receipts and outage behavior.
- [x] Verify two-instance SSE, private signed upload and download, ZIP export, and synthetic PostgreSQL restore in Docker.
- [ ] Verify production bucket policies, live ClamAV and export retention end to end.
- [ ] Configure monitoring, alert delivery, container scan and dependency checks in the deployed environment.
- [x] Check 3,000 local requests over 30 seconds at 100 requests per second with a warm availability cache.
- [ ] Exercise production-like traffic across many clinics and uncached slots.
- [ ] Configure encrypted backups and perform a timed recovery drill in isolated infrastructure.
- [ ] Obtain independent review of authorization, RLS, webhooks and files and a penetration test. Resolve findings before using real patient data.

