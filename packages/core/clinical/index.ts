import { sql, one, type Tx } from '../../db/index.ts'
import { check, type Actor } from '../../shared/index.ts'
export async function clinical(tx: Tx, a: Actor, patient: string) {
  check(
    a.role !== 'receptionist' &&
      (await one(
        tx,
        sql`select p.id from patients p join clinics c on c.id=p.clinic_id where p.id=${patient} and p.deleted_at is null and (${a.role}='clinic_admin' or c.settings->>'doctors_see_all_patients'='true' or exists(select 1 from doctors d where d.user_id=${a.user_id} and (exists(select 1 from appointments where patient_id=p.id and doctor_id=d.id and status not in ('held','expired','cancelled')) or exists(select 1 from visits where patient_id=p.id and doctor_id=d.id))))`,
      )),
    'FORBIDDEN',
    403,
  )
}
export async function visit(tx: Tx, a: Actor, id: string) {
  const v = await one<{ id: string; patient_id: string; doctor_id: string }>(
    tx,
    sql`select * from visits where id=${id} and deleted_at is null`,
  )
  check(v, 'NOT_FOUND', 404)
  await clinical(tx, a, v.patient_id)
  return v
}
