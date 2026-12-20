import { readdir, readFile } from 'node:fs/promises'
import { connect, sql } from './index.ts'
export async function migrate(url: string) {
  const db = connect(url)
  try {
    await db.transaction().execute(async (tx) => {
      await sql`select pg_advisory_xact_lock(83546)`.execute(tx)
      await sql`create table if not exists migrations(name text primary key)`.execute(tx)
      const path = new URL('./migrations/', import.meta.url)
      for (const file of (await readdir(path)).filter((x) => x.endsWith('.sql')).sort()) {
        if (
          (
            await sql`insert into migrations values(${file}) on conflict do nothing returning name`.execute(
              tx,
            )
          ).rows.length
        )
          await sql.raw((await readFile(new URL(file, path), 'utf8')).trim()).execute(tx)
      }
    })
  } finally {
    await db.destroy()
  }
}
if (import.meta.main) await migrate(process.env.DATABASE_URL_MIGRATE!)
