import { sql, rows, type Tx } from '../../db/index.ts'
import { counter, save } from '../audit/index.ts'
import { check, type Actor } from '../../shared/index.ts'
import { transition } from '../scheduling/index.ts'
export const today = sql`(select (now() at time zone timezone)::date from clinics where id=app_clinic_id())`
export async function tickets(tx: Tx, tv: boolean) {
  return rows(
    tx,
    sql`select ${tv ? sql`ticket_number,counter` : sql`*`} from queue_tickets where business_date=${today} ${tv ? sql`and status='called'` : sql``} order by ticket_number`,
  )
}
export async function arrive(tx: Tx, a: Actor, b: { appointmentId?: string; patientId?: string }) {
  const patient_id = b.appointmentId
    ? (await transition(tx, b.appointmentId, 'arrived', a)).patient_id
    : b.patientId
  check(patient_id)
  const [{ d }] = await rows<{ d: string }>(tx, sql`select ${today}::text d`)
  return save(tx, 'queue_tickets', {
    appointment_id: b.appointmentId,
    patient_id,
    business_date: d,
    ticket_number: await counter(tx, 'queue:' + d),
  })
}
