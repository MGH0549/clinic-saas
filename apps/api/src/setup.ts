import { z } from 'zod'
import argon from 'argon2'
import { IANAZone } from 'luxon'
import { one, rows, sql } from '../../../packages/db/index.ts'
import { check, id, label, role, cents, time } from '../../../packages/shared/index.ts'
import { save } from '../../../packages/core/audit/index.ts'
import { page, type Register } from './container.ts'
export function setup(r: Register) {
  const imageUrl = z.union([
    z.url({ protocol: /^https?$/ }).max(2048),
    z
      .string()
      .max(48000)
      .regex(/^data:image\/(jpeg|webp);base64,[a-zA-Z0-9+/]+={0,2}$/),
  ])
  const minutes = z.int().min(1).max(720)
  r('GET', '/clinic', 'staff', null, ({ tx }) =>
    one(tx, sql`select * from clinics where id=app_clinic_id()`),
  )
  r(
    'PATCH',
    '/clinic',
    'admin',
    z
      .object({
        name: label,
        phone: label,
        address: label,
        logo_url: imageUrl.nullable(),
        timezone: label.refine((x) => IANAZone.isValidZone(x)),
        locale: z.enum(['ar', 'en']),
        settings: z
          .object({
            doctors_see_all_patients: z.boolean(),
            lead_minutes: cents,
            horizon_days: z.int().min(1).max(365),
            max_bookings: minutes,
            whatsapp_otp: z.boolean(),
            rxThermal: z.boolean(),
            receiptA5: z.boolean(),
            indic: z.boolean(),
            any_doctor: z.boolean(),
            reminder_1: z.int().min(0).max(168),
            reminder_2: z.int().min(0).max(168),
            quiet_start: z.int().min(0).max(23),
            quiet_end: z.int().min(0).max(23),
          })
          .partial(),
      })
      .partial(),
    async ({ tx, b, cid }) => {
      if (b.settings) {
        const current = await one<{ settings: object }>(
          tx,
          sql`select settings from clinics where id=app_clinic_id() for update`,
        )
        b.settings = { ...current?.settings, ...b.settings }
      }
      return save(tx, 'clinics', b, cid)
    },
  )
  const doctor = z.object({
    display_name: label,
    user_id: id.nullish(),
    specialty: label.optional(),
    bio: z.string().optional(),
    photo_url: imageUrl.nullish(),
    slot_minutes: minutes.optional(),
    buffer_minutes: minutes.or(z.literal(0)).optional(),
    active: z.boolean().optional(),
  })
  const service = z.object({
    name_ar: label,
    name_en: label,
    duration_minutes: minutes,
    price_cents: cents,
    active: z.boolean().optional(),
    doctor_ids: z.array(id).min(1),
  })
  for (const table of ['doctors', 'services', 'users', 'audit']) {
    r(
      'GET',
      '/' + table,
      table === 'users' || table === 'audit' ? 'admin' : 'staff',
      page,
      ({ tx, b }) =>
        rows(
          tx,
          sql`select * from ${table === 'users' ? sql`(select u.id,u.email,u.name,m.role,m.active from memberships m join users u on u.id=m.user_id) u` : table === 'services' ? sql`(select s.*,array(select doctor_id from service_doctors where service_id=s.id) doctor_ids from services s) s` : sql.table(table === 'audit' ? 'audit_logs' : table)} where id>coalesce(${b.cursor ?? null}::uuid,'00000000-0000-0000-0000-000000000000') order by id limit ${b.limit}`,
        ),
    )
  }
  for (const create of [true, false]) {
    const method = create ? 'POST' : 'PATCH',
      suffix = create ? '' : '/:id'
    r(
      method,
      '/doctors' + suffix,
      'admin',
      create ? doctor : doctor.partial(),
      async ({ tx, b, p }) => {
        if (b.user_id)
          check(
            await one(
              tx,
              sql`select id from memberships where user_id=${b.user_id} and role='doctor' and active`,
            ),
          )
        return save(tx, 'doctors', b, p.id)
      },
    )
    r(
      method,
      '/services' + suffix,
      'admin',
      create ? service : service.partial(),
      async ({ tx, b, p }) => {
        const { doctor_ids, ...data } = b
        const s = Object.keys(data).length ? await save(tx, 'services', data, p.id) : { id: p.id }
        if (doctor_ids) {
          await sql`delete from service_doctors where service_id=${s.id}`.execute(tx)
          for (const doctor_id of doctor_ids)
            await save(tx, 'service_doctors', { service_id: s.id, doctor_id })
        }
        return s
      },
    )
  }
  r(
    'POST',
    '/users',
    'admin',
    z.object({ email: z.email(), password: z.string().min(12).max(256), name: label, role }),
    async ({ tx, b }) => {
      const u = await save(tx, 'users', {
        email: b.email,
        name: b.name,
        password_hash: await argon.hash(b.password),
      })
      await save(tx, 'memberships', { user_id: u.id, role: b.role })
      return { id: u.id }
    },
  )
  r(
    'PATCH',
    '/users/:id',
    'admin',
    z.object({ role, active: z.boolean().optional() }),
    async ({ tx, b, p, a }) => {
      check(p.id !== a.user_id)
      check(
        await one(
          tx,
          sql`update memberships set role=${b.role},active=coalesce(${b.active ?? null},active) where user_id=${p.id} returning id`,
        ),
      )
    },
  )
  const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  r(
    'PUT',
    '/doctors/:id/schedule',
    'admin',
    z
      .array(z.object({ weekday: z.int().min(0).max(6), start_time: clock, end_time: clock }))
      .max(50),
    async ({ tx, p, b }) => {
      await sql`delete from doctor_schedules where doctor_id=${p.id}`.execute(tx)
      for (const item of b) await save(tx, 'doctor_schedules', { ...item, doctor_id: p.id })
    },
  )
  r('GET', '/doctors/:id/exceptions', 'staff', null, ({ tx, p }) =>
    rows(
      tx,
      sql`select * from schedule_exceptions where doctor_id=${p.id} order by starts_at limit 100`,
    ),
  )
  r(
    'POST',
    '/doctors/:id/exceptions',
    'admin',
    z.object({
      starts_at: time,
      ends_at: time,
      kind: z.enum(['off', 'extra']),
      note: label.optional(),
    }),
    ({ tx, p, b }) => save(tx, 'schedule_exceptions', { ...b, doctor_id: p.id }),
  )
  r('GET', '/public/clinics/:slug', 'public', null, async ({ tx }) => ({
    ...(await one(
      tx,
      sql`select name,logo_url,locale,timezone,address,phone,coalesce((settings->>'whatsapp_otp')::boolean,false) otp,coalesce((settings->>'any_doctor')::boolean,false) "anyDoctor",coalesce((settings->>'indic')::boolean,false) indic from clinics where id=app_clinic_id()`,
    )),
    doctors: await rows(
      tx,
      sql`select id,display_name,specialty,bio,photo_url from doctors where active`,
    ),
    services: await rows(
      tx,
      sql`select id,name_ar,name_en,duration_minutes,price_cents,array(select doctor_id from service_doctors where service_id=s.id) doctor_ids from services s where active`,
    ),
    hours: await rows(tx, sql`select doctor_id,weekday,start_time,end_time from doctor_schedules`),
  }))
}
