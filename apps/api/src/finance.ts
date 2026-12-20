import { z } from 'zod'
import { sql, one, rows } from '../../../packages/db/index.ts'
import { check, id, label, cents, date } from '../../../packages/shared/index.ts'
import { save, counter, record } from '../../../packages/core/audit/index.ts'
import { day, totals } from '../../../packages/core/billing/index.ts'
import { page, type Register } from './container.ts'
export function finance(r: Register) {
  for (const table of ['expenses', 'invoices'])
    r('GET', '/' + table, 'staff', page, ({ tx, b }) =>
      rows(
        tx,
        sql`select * from ${sql.table(table)} where id>coalesce(${b.cursor ?? null}::uuid,'00000000-0000-0000-0000-000000000000') order by id limit ${b.limit}`,
      ),
    )
  r('GET', '/invoices/:id', 'staff', null, async ({ tx, p }) => {
    const invoice = await one(tx, sql`select * from invoices where id=${p.id}`)
    check(invoice, 'NOT_FOUND', 404)
    return {
      ...invoice,
      items: await rows(tx, sql`select * from invoice_items where invoice_id=${p.id}`),
      payments: await rows(tx, sql`select * from payments where invoice_id=${p.id}`),
    }
  })
  r(
    'POST',
    '/invoices',
    'billing',
    z.object({
      patient_id: id,
      appointment_id: id.optional(),
      discount_cents: cents.default(0),
      items: z
        .array(
          z.object({
            qty: z.int().positive().max(10000),
            unit_price_cents: cents,
            description: label,
          }),
        )
        .min(1)
        .max(100),
    }),
    async ({ tx, b }) => {
      await day(tx)
      const { items, ...data } = b
      if (b.appointment_id)
        check(
          await one(
            tx,
            sql`select id from appointments where id=${b.appointment_id} and patient_id=${b.patient_id}`,
          ),
        )
      const subtotal_cents = items.reduce((s, i) => s + i.qty * i.unit_price_cents, 0)
      check(subtotal_cents >= b.discount_cents && subtotal_cents <= 2147483647)
      const inv = await save(tx, 'invoices', {
        ...data,
        subtotal_cents,
        total_cents: subtotal_cents - b.discount_cents,
      })
      for (const item of items) await save(tx, 'invoice_items', { ...item, invoice_id: inv.id })
      return inv
    },
  )
  r('POST', '/invoices/:id/issue', 'billing', null, async ({ tx, p }) => {
    await day(tx)
    check(
      await one(tx, sql`select id from invoices where id=${p.id} and status='draft' for update`),
      'INVALID_STATE',
      409,
    )
    return save(
      tx,
      'invoices',
      { status: 'issued', number: await counter(tx, 'invoice'), issued_at: new Date() },
      p.id,
    )
  })
  r(
    'POST',
    '/invoices/:id/payments',
    'billing',
    z.object({ amount_cents: cents.positive(), method: z.enum(['cash', 'card', 'transfer']) }),
    async ({ tx, p, b, a }) => {
      await day(tx)
      const inv = await one<{ due: number; appointment_id: string }>(
        tx,
        sql`select appointment_id,total_cents-coalesce((select sum(amount_cents) from payments where invoice_id=i.id),0)::int due from invoices i where id=${p.id} and status in ('issued','partially_paid') for update`,
      )
      check(inv && inv.due >= b.amount_cents, 'INVALID_PAYMENT', 409)
      await save(
        tx,
        'invoices',
        { status: inv.due === b.amount_cents ? 'paid' : 'partially_paid' },
        p.id,
      )
      return save(tx, 'payments', {
        ...b,
        invoice_id: p.id,
        appointment_id: inv.appointment_id,
        received_by: a.support ? null : a.user_id,
      })
    },
  )
  r('POST', '/invoices/:id/void', 'admin', z.object({ reason: label }), async ({ tx, p, b }) => {
    const { tz } = await day(tx)
    const inv = await one<{ d: string }>(
      tx,
      sql`select (issued_at at time zone ${tz})::date::text d from invoices where id=${p.id} and status not in ('void','draft') for update`,
    )
    check(inv)
    await day(tx, inv.d)
    return save(tx, 'invoices', { status: 'void', void_reason: b.reason }, p.id)
  })
  r(
    'POST',
    '/expenses',
    'billing',
    z.object({ category: label, amount_cents: cents.positive(), note: label.optional() }),
    async ({ tx, b }) => {
      await day(tx)
      return save(tx, 'expenses', b)
    },
  )
  r('GET', '/closings/:date', 'staff', null, async ({ tx, p }) => {
    const { d, tz } = await day(tx, p.date, true)
    return (
      (await one(
        tx,
        sql`select * from daily_closings where business_date=${d} and reopened_at is null`,
      )) ?? { totals: await totals(tx, d, tz) }
    )
  })
  r('POST', '/closings/:date/close', 'billing', null, async ({ tx, p, a }) => {
    const { d, tz } = await day(tx, p.date)
    return one(
      tx,
      sql`insert into daily_closings(business_date,totals,closed_by,closed_at) values(${d},${await totals(tx, d, tz)},${a.support ? null : a.user_id},now()) on conflict(clinic_id,business_date) do update set totals=excluded.totals,closed_by=excluded.closed_by,closed_at=now(),reopened_at=null,reopened_by=null returning *`,
    )
  })
  r(
    'POST',
    '/closings/:date/reopen',
    'admin',
    z.object({ reason: label }),
    async ({ tx, p, b, a }) => {
      await day(tx, p.date, true)
      const row = await one(
        tx,
        sql`update daily_closings set reopened_by=${a.support ? null : a.user_id},reopened_at=now() where business_date=${p.date} and reopened_at is null returning id`,
      )
      check(row)
      await record(tx, a, 'closing.reopened', row.id, b)
    },
  )
  r('GET', '/reports/summary', 'staff', z.object({ from: date, to: date }), async ({ tx, b }) =>
    one(
      tx,
      sql`with visits as (select a.status,a.source from appointments a join clinics c on c.id=a.clinic_id where (starts_at at time zone c.timezone)::date between ${b.from} and ${b.to} and a.status not in ('held','expired')), ap as (select status,count(*) n from visits group by status) select (select jsonb_object_agg(source,n) from (select source,count(*) n from visits group by source) channels) sources,jsonb_object_agg(status,n) appointments,coalesce(sum(n) filter(where status='no_show')/nullif(sum(n),0),0) no_show_rate,(select coalesce(sum(amount_cents),0) from payments p join clinics c on c.id=p.clinic_id where (received_at at time zone c.timezone)::date between ${b.from} and ${b.to}) revenue_cents from ap`,
    ),
  )
}
