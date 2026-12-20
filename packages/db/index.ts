import type { DB as Schema } from './generated.ts'
import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely'
import pg from 'pg'
const pools = new WeakMap<Kysely<Schema>, pg.Pool>()
export function poolStats(db: DB) {
  const pool = pools.get(db)!
  return { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount }
}
export const connect = (connectionString: string) => {
  const pool = new pg.Pool({ connectionString, max: 15, connectionTimeoutMillis: 3000 })
  pool.on('error', () => console.error('DATABASE_CONNECTION_ERROR'))
  const db = new Kysely<Schema>({
    dialect: new PostgresDialect({
      pool,
    }),
  })
  pools.set(db, pool)
  return db
}
export type DB = ReturnType<typeof connect>
export type Tx = Transaction<Schema>
export async function withClinic<T>(db: DB, clinic: string, fn: (tx: Tx) => Promise<T>) {
  return db.transaction().execute(async (tx) => {
    await sql`select set_config('app.clinic_id',${clinic},true)`.execute(tx)
    return fn(tx)
  })
}
export { sql }
export async function rows<T extends object = Record<string, unknown>>(
  tx: Tx | DB,
  q: ReturnType<typeof sql>,
) {
  return (await q.execute(tx)).rows as T[]
}
export async function one<T extends object = Record<string, unknown>>(
  tx: Tx | DB,
  q: ReturnType<typeof sql>,
) {
  return (await rows<T>(tx, q))[0] as T | undefined
}
