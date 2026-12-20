import { sql, one, type Tx } from '../../db/index.ts'
import { check, type Actor } from '../../shared/index.ts'
export async function record(
  tx: Tx,
  a: Actor | null,
  action: string,
  entity?: unknown,
  meta?: object,
) {
  await sql`insert into audit_logs(actor_user_id,actor_role,action,entity_id,meta) values(${a?.user_id ?? null},${a?.role ?? 'public'},${action},${entity ?? null},${meta ?? null})`.execute(
    tx,
  )
}
export async function save(tx: Tx, table: string, values: object, id?: string) {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined)
  check(entries.length)
  const r = await one<{ id: string } & Record<string, unknown>>(
    tx,
    id
      ? sql`update ${sql.table(table)} set ${sql.join(entries.map(([k, v]) => sql`${sql.ref(k)}=${v}`))} where id=${id} returning *`
      : sql`insert into ${sql.table(table)} (${sql.join(entries.map(([k]) => sql.ref(k)))}) values (${sql.join(entries.map(([, v]) => v))}) returning *`,
  )
  check(r, 'NOT_FOUND', 404)
  return r
}
export async function counter(tx: Tx, name: string) {
  return (await one<{ value: number }>(
    tx,
    sql`insert into clinic_counters(name,value) values(${name},1) on conflict(clinic_id,name) do update set value=clinic_counters.value+1 returning value`,
  ))!.value
}
