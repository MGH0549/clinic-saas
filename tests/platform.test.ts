import { expect, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import { generateSecret, generate } from 'otplib'
import argon from 'argon2'
import { database } from './database.ts'
import { build } from '../apps/api/src/container.ts'
import { seal } from '../packages/core/identity/index.ts'
import { connect, sql, one } from '../packages/db/index.ts'
import { config } from '../packages/shared/index.ts'
import { maintenance } from '../apps/api/src/renewals.ts'
test('platform isolation, conversion, billing, entitlements and scoped support', async () => {
  const { db, url, stop } = await database(55784)
  const key = randomUUID(),
    email = 'owner@example.test',
    password = randomUUID(),
    secret = generateSecret(),
    dsn = url.replace('app_user', 'app_platform'),
    owner = connect(dsn)
  let invite = ''
  const app = await build(
    config.parse({
      DATABASE_URL: url,
      DATABASE_URL_PLATFORM: dsn,
      PLATFORM_JWT_SECRET: key,
      JWT_ACCESS_SECRET: randomUUID(),
      APP_BASE_URL: 'https://app.test',
      PUBLIC_BOOKING_BASE_URL: 'https://public.test',
      OWNER_APP_BASE_URL: 'https://owner.test',
      REDIS_URL: 'redis://localhost',
      LOG_LEVEL: 'silent',
      NODE_ENV: 'test',
    }),
    async (d) => {
      invite = d.link.split('#')[1]
    },
  )
  try {
    for (const table of ['patients', 'visits', 'users', 'appointments', 'clinics'])
      await expect(
        sql`select * from ${sql.table(table)} limit 1`.execute(owner),
      ).rejects.toMatchObject({ code: '42501' })
    await sql`insert into platform.platform_admins(email,password_hash,mfa_secret_enc,role) values(${email},${await argon.hash(password)},${seal(key, secret)},'owner')`.execute(
      db,
    )
    const plan = await one(
      db,
      sql`update platform.plans set active=true,price_cents=50000 where key='basic' returning id`,
    )
    let bearer = ''
    async function call(path: string, payload?: object, status = 200, auth = bearer) {
      const res = await app.inject({
        url: '/v1' + path,
        method: payload ? 'POST' : 'GET',
        payload,
        headers: auth ? { authorization: 'Bearer ' + auth } : {},
      })
      expect(res.statusCode, path + ' ' + (res.statusCode === 200 ? '' : res.body)).toBe(status)
      return res.json()
    }
    const login = await call('/platform/auth/login', { email, password })
    bearer = (
      await call('/platform/auth/mfa/verify', {
        challenge: login.challenge,
        code: await generate({ secret }),
      })
    ).accessToken
    expect((await call('/platform/settings')).trial_days).toBe(14)
    expect(
      (
        await app.inject({
          url: '/v1/platform/settings',
          method: 'PUT',
          headers: { authorization: 'Bearer ' + bearer },
          payload: { extra_message_price_cents: 42 },
        })
      ).statusCode,
    ).toBe(200)
    expect((await call('/platform/settings')).extra_message_price_cents).toBe(42)
    await call('/patients', undefined, 401)
    for (const role of ['sales', 'support']) {
      const email = role + '@example.test'
      await sql`insert into platform.platform_admins(email,password_hash,mfa_secret_enc,role) select ${email},password_hash,mfa_secret_enc,${role} from platform.platform_admins where role='owner'`.execute(
        db,
      )
      const { challenge } = await call('/platform/auth/login', { email, password })
      const token = (
        await call('/platform/auth/mfa/verify', { challenge, code: await generate({ secret }) })
      ).accessToken
      await call('/platform/plans', undefined, 403, token)
      await call(
        '/platform/plans/' + plan!.id + '/price',
        { price_cents: 100, effective_from: new Date().toISOString() },
        403,
        token,
      )
      await call(
        role === 'sales' ? '/platform/support-requests' : '/platform/demo-requests',
        undefined,
        403,
        token,
      )
      await call('/platform/clinics', undefined, 200, token)
    }
    const demo = {
      clinic_name: 'Test clinic',
      contact_name: 'Doctor',
      phone: '01012345678',
      specialty: 'dental',
      preferred_time: 'am',
      doctors_range: '1',
      consent: true,
    }
    await call('/public/demo-requests', { ...demo, website: 'spam' }, 400)
    await call('/public/demo-requests', demo)
    await call('/public/demo-requests', demo)
    const leads = await call('/platform/demo-requests')
    expect(leads).toHaveLength(1)
    const convert = '/platform/demo-requests/' + leads[0].id + '/convert',
      admin = 'admin@example.test',
      body = { slug: 'newclinic', email: admin, plan_id: plan!.id }
    await call(convert, { ...body, coupon: 'absent' }, 400)
    expect(await one(db, sql`select id from clinics`)).toBeUndefined()
    const { id: clinicId } = await call(convert, body)
    await call('/auth/password/reset', { clinicId, email: admin, token: invite, password })
    const staff = (await call('/auth/login', { clinicId, email: admin, password })).accessToken
    await call('/platform/me', undefined, 401, staff)
    await call('/platform/plans/' + plan!.id + '/price', {
      price_cents: 60000,
      effective_from: new Date().toISOString(),
    })
    expect((await call('/public/plans'))[0].price_cents).toBe(60000)
    expect((await call('/subscription', undefined, 200, staff)).price_cents_locked).toBe(50000)
    await call('/doctors', { display_name: 'Second' }, 409, staff)
    await call('/invoices', undefined, 403, staff)
    const request = await call('/platform/support-requests', {
      clinic_id: clinicId,
      reason: 'Verify calendar',
      duration_minutes: 15,
    })
    const start = '/platform/support-sessions',
      data = { request_id: request.id }
    await call(start, data, 403)
    await call('/support-requests/' + request.id + '/approve', { write: false }, 200, staff)
    const session = (await call(start, data)).accessToken
    await call('/patients', undefined, 200, session)
    await call('/whatsapp/status', undefined, 403, session)
    await call('/whatsapp/connect', {}, 403, staff)
    await call(
      '/patients',
      { full_name: 'Test patient', phone_e164: '+201000000000' },
      403,
      session,
    )
    expect(
      await one(
        db,
        sql`select id from audit_logs where actor_role='support' and meta ? 'platform_admin_id'`,
      ),
    ).toBeTruthy()
    await call('/support-requests/' + request.id + '/revoke', {}, 200, staff)
    await call('/patients', undefined, 401, session)
    const write = await call('/platform/support-requests', {
      clinic_id: clinicId,
      scope: 'write',
      reason: 'Test explicit approval',
      duration_minutes: 5,
    })
    const approve = '/support-requests/' + write.id + '/approve'
    await call(approve, { write: false }, 409, staff)
    await call(approve, { write: true }, 200, staff)
    const scoped = (await call(start, { request_id: write.id })).accessToken
    await call('/patients', undefined, 200, scoped)
    await sql`update platform.support_access_requests set expires_at=now()-interval '1 second' where id=${write.id}`.execute(
      db,
    )
    await call('/patients', undefined, 401, scoped)
    const invoice = await call('/platform/subscription-invoices', { clinic_id: clinicId })
    await call('/platform/subscription-invoices/' + invoice.id + '/issue', {})
    await call('/platform/subscription-invoices/' + invoice.id + '/mark-paid', {
      method: 'cash',
      reference: 'receipt',
      amount_cents: Number(invoice.total_cents),
    })
    await call('/platform/clinics/' + clinicId + '/suspend', { name: demo.clinic_name })
    await call('/public/clinics/newclinic', undefined, 423)
    await call('/patients', { full_name: 'Test patient', phone_e164: '+201000000000' }, 423, staff)
    await sql`update platform.subscriptions set status='trial',trial_ends_at=now()-interval '10 days'`.execute(
      db,
    )
    await owner.transaction().execute(async (tx) => {
      await sql`set local search_path=platform,public`.execute(tx)
      await maintenance(tx)
    })
    expect((await call('/subscription', undefined, 200, staff)).status).toBe('expired')
    await db.transaction().execute(async (tx) => {
      await sql`select set_config('app.clinic_id',${clinicId},true)`.execute(tx)
      await sql`insert into patients(full_name,name_normalized,phone_e164) values('Test','test','+201000000000')`.execute(
        tx,
      )
      expect((await one(tx, sql`select platform.redact_due() ok`))?.ok).toBe(false)
      await sql`update platform.subscriptions set status='cancelled',cancelled_at=now()-interval '100 days',retention_review_at=now()-interval '1 day' where clinic_id=${clinicId}`.execute(
        tx,
      )
      expect((await one(tx, sql`select platform.redact_due() ok`))?.ok).toBe(true)
      expect(
        await one(tx, sql`select id from patients where clinic_id=${clinicId}`),
      ).toBeUndefined()
      expect(
        await one(
          tx,
          sql`select id from platform.platform_audit_logs where action='retention.redact'`,
        ),
      ).toBeTruthy()
    })
  } finally {
    await app.close()
    await owner.destroy()
    await stop()
  }
}, 60000)
