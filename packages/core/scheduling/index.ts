import { DateTime } from 'luxon'
import { one, rows, sql, type Tx } from '../../db/index.ts'
import { check, type Actor } from '../../shared/index.ts'
import { save } from '../audit/index.ts'
import { hash, token, seal } from '../identity/index.ts'
import { patient } from '../patients/index.ts'
export type Slot = { doctorId: string; serviceId: string; startsAt: string }
type Window = { starts_at: Date; ends_at: Date; kind: string }
type Schedule = { weekday: number; start_time: string; end_time: string }
export function generate(
  start: DateTime,
  end: DateTime,
  schedules: Schedule[],
  exceptions: Window[],
  minutes: number,
  earliest: number,
  latest: number,
) {
  const result = new Map<number, Date>()
  const step = minutes * 60000
  function add(from: number, to: number) {
    for (
      let t = from + Math.max(0, Math.ceil((+start - from) / step)) * step;
      t + step <= to && t < +end && t <= latest;
      t += step
    )
      if (
        t >= earliest &&
        !exceptions.some((x) => x.kind !== 'extra' && +x.starts_at < t + step && +x.ends_at > t)
      )
        result.set(t, new Date(t + step))
  }
  for (let day = start; day < end; day = day.plus({ days: 1 }).startOf('day')) {
    for (const s of schedules.filter((x) => x.weekday === day.weekday % 7)) {
      const local = (t: string) =>
        DateTime.fromISO(day.toISODate() + 'T' + t, { zone: start.zoneName! })
      add(+local(s.start_time), +local(s.end_time))
    }
  }
  for (const x of exceptions) if (x.kind === 'extra') add(+x.starts_at, +x.ends_at)
  return [...result]
    .sort(([a], [b]) => a - b)
    .map(([t, end]) => ({ startsAt: new Date(t).toISOString(), endsAt: end.toISOString() }))
}
export async function own(tx: Tx, a: Actor | null, doctor: string) {
  if (a?.role === 'doctor')
    check(
      await one(tx, sql`select id from doctors where id=${doctor} and user_id=${a.user_id}`),
      'FORBIDDEN',
      403,
    )
}
export async function slots(
  tx: Tx,
  s: { doctorId: string; serviceId: string; from: string; to: string },
  reception = false,
) {
  const d = await one<{
    timezone: string
    minutes: number
    settings: { lead_minutes?: number; horizon_days?: number }
  }>(
    tx,
    sql`select c.timezone,c.settings,s.duration_minutes+d.buffer_minutes minutes from service_doctors sd join doctors d on d.id=sd.doctor_id join services s on s.id=sd.service_id join clinics c on c.id=d.clinic_id where d.active and s.active and d.id=${s.doctorId} and s.id=${s.serviceId}`,
  )
  check(d, 'NOT_FOUND', 404)
  const zone = d.timezone,
    start = DateTime.fromISO(s.from, { zone }).startOf('day'),
    end = DateTime.fromISO(s.to, { zone }).plus({ days: 1 }).startOf('day')
  check(
    start.isValid &&
      end.isValid &&
      end > start &&
      end.diff(start, 'days').days <= 63 &&
      d.minutes > 0,
  )
  const schedule = await rows<Schedule>(
    tx,
    sql`select * from doctor_schedules where doctor_id=${s.doctorId}`,
  )
  const busy = await rows<Window>(
    tx,
    sql`select starts_at,ends_at,kind from schedule_exceptions where doctor_id=${s.doctorId} and ends_at>${start.toJSDate()} and starts_at<${end.toJSDate()} union all select starts_at,ends_at,'busy' from appointments where doctor_id=${s.doctorId} and ends_at>${start.toJSDate()} and starts_at<${end.plus({ days: 1 }).toJSDate()} and (status in ('booked','confirmed','arrived','in_visit') or (status='held' and hold_expires_at>now()))`,
  )
  return generate(
    start,
    end,
    schedule,
    busy,
    d.minutes,
    Date.now() + (reception ? 0 : (d.settings.lead_minutes ?? 60) * 60000),
    +DateTime.now()
      .setZone(zone)
      .plus({ days: d.settings.horizon_days ?? 60 }),
  )
}
export async function expire(tx: Tx) {
  await sql`with e as (update appointments set status='expired',hold_hash=null where status='held' and hold_expires_at<=now() returning id) insert into appointment_status_history(appointment_id,from_status,to_status) select id,'held','expired' from e`.execute(
    tx,
  )
}
export async function hold(tx: Tx, s: Slot, a: Actor | null, source = 'online', previous?: string) {
  await own(tx, a, s.doctorId)
  await expire(tx)
  const starts_at = new Date(s.startsAt)
  const available = await slots(
    tx,
    {
      ...s,
      from: new Date(+starts_at - 86400000).toISOString().slice(0, 10),
      to: new Date(+starts_at + 86400000).toISOString().slice(0, 10),
    },
    !!a,
  )
  const slot = available.find((x) => x.startsAt === starts_at.toISOString())
  check(slot, 'SLOT_TAKEN', 409)
  const holdSecret = token(),
    expiresAt = new Date(Date.now() + 300000)
  const row = await save(tx, 'appointments', {
    doctor_id: s.doctorId,
    service_id: s.serviceId,
    starts_at,
    ends_at: slot.endsAt,
    status: 'held',
    source,
    hold_hash: hash(holdSecret),
    hold_expires_at: expiresAt,
    rescheduled_from_id: previous,
  })
  await save(tx, 'appointment_status_history', {
    appointment_id: row.id,
    to_status: 'held',
    actor_user_id: a?.support ? null : a?.user_id,
  })
  return { holdId: row.id, holdSecret, expiresAt }
}
const states: Record<string, string[]> = {
  held: ['booked', 'expired'],
  booked: ['confirmed', 'cancelled', 'no_show', 'arrived'],
  confirmed: ['cancelled', 'no_show', 'arrived'],
  arrived: ['in_visit', 'cancelled'],
  in_visit: ['completed'],
}
export type Appointment = {
  reminders: boolean
  id: string
  patient_id: string
  doctor_id: string
  service_id: string
  status: string
  starts_at: Date
  ends_at: Date
  source: string
  reason: string
}
export async function transition(
  tx: Tx,
  id: string,
  to: string,
  a: Actor | null,
  reason?: string,
  key?: string,
) {
  const row = await one<Appointment>(tx, sql`select * from appointments where id=${id} for update`)
  check(row, 'NOT_FOUND', 404)
  await own(tx, a, row.doctor_id)
  check(states[row.status]?.includes(to), 'INVALID_TRANSITION', 409)
  await save(
    tx,
    'appointments',
    { status: to, ...(row.status === 'held' ? { hold_hash: null, hold_expires_at: null } : {}) },
    id,
  )
  if (['in_visit', 'completed', 'cancelled', 'no_show'].includes(to)) {
    const next = to === 'completed' ? 'done' : to === 'in_visit' ? 'in_visit' : 'skipped'
    await sql`update queue_tickets set status=${next} where appointment_id=${id} and status in ('waiting','called','in_visit') and status<>${next}`.execute(
      tx,
    )
  }
  await save(tx, 'appointment_status_history', {
    appointment_id: id,
    from_status: row.status,
    to_status: to,
    actor_user_id: a?.support ? null : a?.user_id,
    reason,
  })
  if (['no_show', 'cancelled', 'arrived'].includes(to))
    await sql`update scheduled_messages set status='cancelled' where appointment_id=${id} and status in ('pending','processing')`.execute(
      tx,
    )
  if (to === 'cancelled') {
    if (row.reminders) await schedule(tx, row, 'appointment_cancelled', new Date())
    if (key && reason !== 'rescheduled') await offer(tx, row, key)
  }
  return row
}
export async function remind(tx: Tx, id: string) {
  const appointment = await one<Appointment>(
    tx,
    sql`select * from appointments where id=${id} and status in ('booked','confirmed') and reminders and starts_at>now() for update`,
  )
  check(appointment, 'INVALID_STATE', 409)
  const recent = await one(
    tx,
    sql`select id from scheduled_messages where appointment_id=${id} and template_key like 'appointment_reminder_%' and send_at between now()-interval '5 minutes' and now()`,
  )
  check(!recent, 'RATE_LIMIT', 429)
  await schedule(tx, appointment, 'appointment_reminder_now', new Date())
}
async function schedule(
  tx: Tx,
  row: Appointment,
  template_key: string,
  send_at: Date,
  link_enc?: string,
) {
  await save(tx, 'scheduled_messages', {
    appointment_id: row.id,
    patient_id: row.patient_id,
    template_key,
    send_at,
    dedupe_key: [row.id, template_key, send_at.toISOString()].join(':'),
    link_enc,
  })
}
export async function offer(tx: Tx, row: Appointment, key: string) {
  const w = await one<{ id: string; patient_id: string }>(
    tx,
    sql`select id,patient_id from waitlist_entries where status='active' and doctor_id=${row.doctor_id} and service_id=${row.service_id} and earliest<=${row.starts_at} and latest>=${row.starts_at} and ${row.starts_at}::timestamptz>now() order by created_at limit 1 for update skip locked`,
  )
  if (w) {
    const t = token()
    await save(
      tx,
      'waitlist_entries',
      {
        status: 'offered',
        appointment_id: row.id,
        offer_token_hash: hash(t),
        offer_expires_at: new Date(Date.now() + 900000),
      },
      w.id,
    )
    await schedule(
      tx,
      { ...row, patient_id: w.patient_id },
      'waitlist_offer',
      new Date(),
      seal(key, t),
    )
  }
}
export async function book(
  tx: Tx,
  b: {
    holdId: string
    holdSecret: string
    reminders?: boolean
    patient?: { name: string; phone: string }
    patientId?: string
    reason?: string
  },
  a: Actor | null,
  key: string,
) {
  const h = await one<
    Appointment & { maximum: number; settings: { reminder_1?: number; reminder_2?: number } }
  >(
    tx,
    sql`select a.*,c.settings,coalesce((c.settings->>'max_bookings')::int,3) maximum from appointments a join clinics c on c.id=a.clinic_id where a.id=${b.holdId} and a.status='held' and hold_hash=${hash(b.holdSecret)} and hold_expires_at>clock_timestamp() for update of a`,
  )
  check(h, 'HOLD_INVALID', 409)
  const patient_id = b.patientId ?? (await patient(tx, b.patient!, a ? undefined : h.maximum))
  check(await one(tx, sql`select id from patients where id=${patient_id} and deleted_at is null`))
  const manageToken = token(),
    link = seal(key, manageToken)
  await save(
    tx,
    'appointments',
    {
      patient_id,
      manage_token_hash: hash(manageToken),
      reason: b.reason,
      reminders: b.reminders ?? true,
    },
    h.id,
  )
  const row = await transition(tx, h.id, 'booked', a)
  if (a) await transition(tx, h.id, 'confirmed', a)
  if (b.reminders === false) return { id: h.id, manageToken }
  await schedule(tx, row, 'appointment_confirmation', new Date(), link)
  for (const hours of new Set([h.settings?.reminder_1 ?? 24, h.settings?.reminder_2 ?? 2])) {
    if (!hours) continue
    const at = new Date(+h.starts_at - hours * 3600000)
    if (+at > Date.now()) await schedule(tx, row, 'appointment_reminder_' + hours + 'h', at, link)
  }
  return { id: h.id, manageToken }
}
