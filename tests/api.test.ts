import { sendNext, textFor } from '../apps/api/src/linked.ts'
import { generate as totp } from 'otplib'
import { createHmac } from 'node:crypto'
import { deliver, receive, type Event } from '../packages/core/messaging/index.ts'
import { runImport, preview } from '../packages/core/imports/index.ts'
import { save } from '../packages/core/audit/index.ts'
import { expect, test } from 'vitest'
import { DateTime } from 'luxon'
import argon from 'argon2'
import { randomUUID } from 'node:crypto'
import { database } from './database.ts'
import { build } from '../apps/api/src/container.ts'
import { config } from '../packages/shared/index.ts'
import { sql, rows, connect, withClinic } from '../packages/db/index.ts'
import { normalize, phone } from '../packages/core/patients/index.ts'
import { generate } from '../packages/core/scheduling/index.ts'
test('normalization and Cairo DST', () => {
  expect(normalize(' أَمـيرة   على ')).toBe('اميره علي')
  expect(phone('01012345678')).toBe('+201012345678')
  const d = DateTime.fromISO('2026-04-24', { zone: 'Africa/Cairo' })
  expect(
    generate(
      d,
      d.plus({ days: 1 }).startOf('day'),
      [{ weekday: 5, start_time: '00:00', end_time: '03:00' }],
      [],
      60,
      0,
      Infinity,
    ),
  ).toHaveLength(2)
})
test('tenant, refresh, booking race, clinical and billing', async () => {
  const { db, url, stop } = await database()
  const env = config.parse({
    NODE_ENV: 'test',
    DATABASE_URL: url,
    REDIS_URL: 'redis://localhost',
    JWT_ACCESS_SECRET: randomUUID(),
    APP_BASE_URL: 'https://app.test',
    PUBLIC_BOOKING_BASE_URL: 'https://public.test',
    LOG_LEVEL: 'silent',
  })
  const app = await build(env),
    runtime = connect(url)
  try {
    const c = randomUUID(),
      other = randomUUID(),
      uid = randomUUID(),
      password = randomUUID(),
      email = 'admin@example.org'
    await sql`insert into clinics(id,name,slug) values(${c},'A','alpha'),(${other},'B','beta')`.execute(
      db,
    )
    await sql`insert into users(id,name,email,password_hash) values(${uid},'Admin',${email},${await argon.hash(password)})`.execute(
      db,
    )
    await sql`insert into memberships(clinic_id,user_id,role) values(${c},${uid},'clinic_admin'),(${other},${uid},'doctor')`.execute(
      db,
    )
    const tables = await rows<{ relname: string; ok: boolean }>(
      db,
      sql`select relname,relrowsecurity and relforcerowsecurity ok from pg_class join pg_attribute on attrelid=pg_class.oid where attname='clinic_id' and relkind='r' and relnamespace='public'::regnamespace`,
    )
    expect(tables.length).toBeGreaterThan(25)
    await withClinic(runtime, c, async (tx) => {
      for (const t of tables) {
        expect(t.ok).toBe(true)
        expect(
          await rows(tx, sql`select id from ${sql.table(t.relname)} where clinic_id=${other}`),
        ).toEqual([])
      }
      expect(
        await rows(
          tx,
          sql`update memberships set role='doctor' where clinic_id=${other} returning id`,
        ),
      ).toEqual([])
    })
    expect((await app.inject('/healthz')).statusCode).toBe(200)
    const auth = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { clinicId: c, email, password },
    })
    expect(auth.statusCode, auth.body).toBe(200)
    const refresh = (t: string) =>
      app.inject({
        method: 'POST',
        url: '/v1/auth/refresh',
        cookies: { refresh: t },
        headers: { origin: env.APP_BASE_URL, 'x-requested-with': 'test' },
      })
    const rotated = await refresh(auth.cookies[0].value)
    expect(rotated.statusCode, rotated.body).toBe(200)
    expect((await refresh(auth.cookies[0].value)).statusCode).toBe(401)
    expect((await refresh(rotated.cookies[0].value)).statusCode).toBe(401)
    const headers = { authorization: 'Bearer ' + auth.json().accessToken }
    async function call(
      path: string,
      payload?: object,
      method: 'GET' | 'POST' | 'PUT' = payload ? 'POST' : 'GET',
    ) {
      const res = await app.inject({ url: '/v1' + path, method, headers, payload })
      expect(res.statusCode, path + ' ' + res.body.slice(0, 150)).toBe(200)
      return res.json()
    }
    const doctorId = (await call('/doctors', { display_name: 'Doctor' })).id,
      serviceId = (
        await call('/services', {
          name_ar: 'خدمة',
          name_en: 'Service',
          doctor_ids: [doctorId],
          duration_minutes: 30,
          price_cents: 500,
        })
      ).id
    const day = DateTime.now().setZone('Africa/Cairo').plus({ days: 3 })
    await call(
      '/doctors/' + doctorId + '/schedule',
      [{ weekday: day.weekday % 7, start_time: '10:00', end_time: '13:00' }],
      'PUT',
    )
    const base = '/public/clinics/alpha'
    const slots = await call(
      base +
        '/availability?doctorId=' +
        doctorId +
        '&serviceId=' +
        serviceId +
        '&from=' +
        day.toISODate() +
        '&to=' +
        day.toISODate(),
    )
    expect(slots).toHaveLength(6)
    if (process.env.CLINIC_LOAD === '1') {
      const address = await app.listen({ host: '127.0.0.1', port: 0 })
      process.env.TEST_AVAILABILITY_URL =
        address +
        '/v1' +
        base +
        '/availability?doctorId=' +
        doctorId +
        '&serviceId=' +
        serviceId +
        '&from=' +
        day.toISODate() +
        '&to=' +
        day.toISODate()
      const { execFile } = await import('node:child_process')
      const { promisify } = await import('node:util')
      const result = await promisify(execFile)(process.execPath, ['infra/load.mjs'])
      console.log(result.stdout)
    }
    const requests = await Promise.all(
      Array.from({ length: 50 }, () =>
        app.inject({
          url: '/v1' + base + '/holds',
          method: 'POST',
          payload: { doctorId, serviceId, startsAt: slots[0].startsAt },
        }),
      ),
    )
    expect(requests.filter((r) => r.statusCode === 200)).toHaveLength(1)
    expect(requests.filter((r) => r.json().error?.code === 'SLOT_TAKEN')).toHaveLength(49)
    const hold = requests.find((r) => r.statusCode === 200)!.json()
    const booked = await call(base + '/appointments', {
      ...hold,
      patient: { name: 'Test', phone: '01012345678' },
    })
    expect((await call('/public/appointments/' + booked.manageToken)).status).toBe('booked')
    expect(await rows(db, sql`select id from scheduled_messages`)).toHaveLength(3)
    // Exercise the linked-device queue in isolation. Leave this fixture for Cloud tests.
    await expect(
      withClinic(runtime, c, async (tx) => {
        const sent: string[] = []
        const next = (since: Date, target: string) =>
          sendNext(tx, since, target, env.JWT_ACCESS_SECRET, env.PUBLIC_BOOKING_BASE_URL, {
            linkedDevice: true,
            send: async (name, to, vars, lang) => {
              expect(name).toBe('appointment_confirmation')
              expect(textFor(name, vars, lang)).toContain(vars[1])
              sent.push(to)
              return 'device-1'
            },
          })
        const to = '+201012345678'
        expect(await next(new Date(Date.now() + 60000), to)).toBeUndefined()
        expect(await next(new Date(0), '+201011111111')).toBeUndefined()
        expect(await next(new Date(0), to)).toBe('sent')
        expect(await next(new Date(0), to)).toBeUndefined()
        expect(sent).toEqual([to])
        throw Error('ROLLBACK_LINK_TEST')
      }),
    ).rejects.toThrow('ROLLBACK_LINK_TEST')
    const bad = await app.inject({
      method: 'POST',
      url: '/webhooks/whatsapp',
      payload: { entry: [] },
    })
    expect(bad.statusCode).toBe(401)
    const messages = await rows<{ id: string }>(
      db,
      sql`update scheduled_messages set status='processing' where template_key='appointment_confirmation' returning id`,
    )
    let sends = 0
    const fake = {
      send: async () => {
        sends++
        return 'external'
      },
    }
    await sql`insert into message_templates(clinic_id,key,channel,language,provider_template_name,status) values(${c},'appointment_confirmation','whatsapp','ar','approved','approved')`.execute(
      db,
    )
    await Promise.all(
      [1, 2].map(() =>
        withClinic(runtime, c, (tx) =>
          deliver(
            tx,
            messages[0].id,
            env.JWT_ACCESS_SECRET,
            env.PUBLIC_BOOKING_BASE_URL,
            fake,
            fake,
          ),
        ),
      ),
    )
    expect(sends).toBe(1)
    process.env.WHATSAPP_APP_SECRET = randomUUID()
    process.env.WHATSAPP_PHONE_NUMBER_ID = '123'
    const raw = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: '123' },
                messages: [
                  {
                    id: 'reply',
                    from: '201012345678',
                    context: { id: 'external' },
                    button: { payload: 'Confirm' },
                  },
                ],
              },
            },
          ],
        },
      ],
    })
    for (let i = 0; i < 2; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/whatsapp',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256':
            'sha256=' +
            createHmac('sha256', process.env.WHATSAPP_APP_SECRET).update(raw).digest('hex'),
        },
        payload: raw,
      })
      expect(res.statusCode, res.body).toBe(200)
    }
    const events = await rows<{ data: Event }>(db, sql`select data from jobs where kind='inbound'`)
    expect(events).toHaveLength(1)
    await withClinic(runtime, c, (tx) => receive(tx, events[0].data, env.JWT_ACCESS_SECRET))
    expect((await call('/public/appointments/' + booked.manageToken)).status).toBe('confirmed')
    const patient_id = (await call('/patients'))[0].id
    const visit = await call('/visits', {
      patient_id,
      doctor_id: doctorId,
      appointment_id: booked.id,
    })
    await call('/visits/' + visit.id + '/notes', { body: 'test' })
    expect((await call('/visits/' + visit.id)).notes).toHaveLength(1)
    const draft = () =>
      call('/invoices', {
        patient_id,
        items: [{ description: 'test', qty: 2, unit_price_cents: 501 }],
        discount_cents: 2,
      })
    const invoices = await Promise.all([draft(), draft(), draft()])
    const issued = await Promise.all(
      invoices.map((i) => call('/invoices/' + i.id + '/issue', undefined, 'POST')),
    )
    expect(issued.map((i) => i.number).sort()).toEqual([1, 2, 3])
    const pay = async (value: number) =>
      app.inject({
        method: 'POST',
        url: '/v1/invoices/' + issued[0].id + '/payments',
        headers: { ...headers, 'idempotency-key': 'fixture-1' },
        payload: { method: 'cash', amount_cents: value },
      })
    const paid = await pay(1000)
    expect(paid.statusCode).toBe(200)
    expect((await pay(1000)).json().id).toBe(paid.json().id)
    expect((await pay(999)).statusCode).toBe(409)
    await call('/expenses', { category: 'test', amount_cents: 101 })
    const closing = await call(
      '/closings/' + DateTime.now().setZone('Africa/Cairo').toISODate() + '/close',
      undefined,
      'POST',
    )
    expect(closing.totals).toMatchObject({ invoiced: 3000, net: 899, cash: 1000 })
    expect(
      (
        await app.inject({
          url: '/v1/expenses',
          method: 'POST',
          headers,
          payload: { category: 'test', amount_cents: 1 },
        })
      ).statusCode,
    ).toBe(409)
    await call(base + '/waitlist', {
      patient: { name: 'Next', phone: '01112345678' },
      doctorId,
      serviceId,
      earliest: slots[0].startsAt,
      latest: slots[2].endsAt,
    })
    await call('/public/appointments/' + booked.manageToken + '/cancel', undefined, 'POST')
    expect(
      await rows(db, sql`select id from scheduled_messages where status='cancelled'`),
    ).toHaveLength(2)
    expect(
      await rows(db, sql`select id from waitlist_entries where status='offered'`),
    ).toHaveLength(1)
    await sql`update memberships set role='receptionist' where clinic_id=${c}`.execute(db)
    const reception = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { clinicId: c, email, password },
    })
    expect(
      (
        await app.inject({
          url: '/v1/visits/' + visit.id,
          headers: { authorization: 'Bearer ' + reception.json().accessToken },
        })
      ).statusCode,
    ).toBe(403)
    const receptionHeaders = { authorization: 'Bearer ' + reception.json().accessToken }
    const enrollment = await app.inject({
      method: 'POST',
      url: '/v1/me/mfa/enroll',
      headers: receptionHeaders,
    })
    const code = await totp({ secret: enrollment.json().secret })
    const confirm = await app.inject({
      method: 'POST',
      url: '/v1/me/mfa/confirm',
      headers: receptionHeaders,
      payload: { code },
    })
    expect(confirm.statusCode, confirm.body).toBe(200)
    expect(confirm.json().codes).toHaveLength(10)
    const recovery = () =>
      app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { clinicId: c, email, password, code: confirm.json().codes[0] },
      })
    expect((await recovery()).statusCode).toBe(200)
    expect((await recovery()).statusCode).toBe(401)
    const csv = 'name,phone\n' + 'Example,01212345678\n'.repeat(4999) + 'bad,INVALID'
    const lines = await withClinic(runtime, c, (tx) => preview(tx, Buffer.from(csv), false))
    expect(lines.filter((x) => x.error)).toHaveLength(1)
    const job = await withClinic(runtime, c, (tx) =>
      save(tx, 'jobs', { kind: 'import', data: { lines } }),
    )
    for (let offset = 0; offset < 5000; offset += 500)
      await withClinic(runtime, c, (tx) => runImport(tx, job.id, { lines, offset }))
    expect(await rows(db, sql`select id from patients where full_name='Example'`)).toHaveLength(
      4999,
    )
    await withClinic(runtime, other, async (tx) => {
      for (const { relname } of tables) {
        const table = sql.table(relname)
        expect(await rows(tx, sql`select id from ${table} where clinic_id=${c}`)).toEqual([])
        const [permissions] = await rows(
          tx,
          sql`select has_table_privilege(${relname},'UPDATE') u,has_table_privilege(${relname},'DELETE') d`,
        )
        if (permissions.u)
          expect(
            await rows(
              tx,
              sql`update ${table} set updated_at=now() where clinic_id=${c} returning id`,
            ),
          ).toEqual([])
        if (permissions.d)
          expect(
            await rows(tx, sql`delete from ${table} where clinic_id=${c} returning id`),
          ).toEqual([])
      }
    })
    await expect(
      withClinic(runtime, other, (tx) =>
        sql`insert into patients(clinic_id,full_name,name_normalized,phone_e164) values(${c},'invalid','invalid','+201012345678')`.execute(
          tx,
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      withClinic(runtime, other, (tx) =>
        sql`insert into visits(patient_id,doctor_id) values(${patient_id},${doctorId})`.execute(tx),
      ),
    ).rejects.toMatchObject({ code: '23503' })
  } finally {
    await app.close()
    await runtime.destroy()
    await stop()
  }
}, 90000)
