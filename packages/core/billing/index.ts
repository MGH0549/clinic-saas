import { sql, one, type Tx } from '../../db/index.ts'
import { check } from '../../shared/index.ts'
export async function day(tx: Tx, date?: string, allow = false) {
  await sql`select pg_advisory_xact_lock(hashtext(app_clinic_id()::text))`.execute(tx)
  const row = await one<{ d: string; tz: string }>(
    tx,
    sql`select timezone tz,(now() at time zone timezone)::date::text d from clinics where id=app_clinic_id()`,
  )
  check(row)
  const d = date ?? row.d
  check(d <= row.d)
  if (!allow)
    check(
      !(await one(
        tx,
        sql`select id from daily_closings where business_date=${d} and reopened_at is null`,
      )),
      'DAY_CLOSED',
      409,
    )
  return { d, tz: row.tz }
}
export async function totals(tx: Tx, d: string, tz: string) {
  const r = await one(
    tx,
    sql`with p as (select coalesce(sum(amount_cents) filter(where method='cash'),0) cash,coalesce(sum(amount_cents) filter(where method='card'),0) card,coalesce(sum(amount_cents) filter(where method='transfer'),0) transfer,coalesce(sum(amount_cents),0) collected from payments where (received_at at time zone ${tz})::date=${d}), e as (select coalesce(sum(amount_cents),0) expenses from expenses where (spent_at at time zone ${tz})::date=${d}),i as (select coalesce(sum(total_cents),0) invoiced from invoices where status!='void' and (issued_at at time zone ${tz})::date=${d}) select to_jsonb(p)||to_jsonb(e)||to_jsonb(i)||jsonb_build_object('net',collected-expenses) totals from p,e,i`,
  )
  return r!.totals
}
export interface PaymentProvider {
  createPayment(): never
  verifyWebhook(): never
  getStatus(): never
  refund(): never
  createSupplier(): never
}
export class MyFatoorahProvider implements PaymentProvider {
  createPayment(): never {
    throw new Error('NOT_IMPLEMENTED')
  }
  verifyWebhook = this.createPayment
  getStatus = this.createPayment
  refund = this.createPayment
  createSupplier = this.createPayment
}
