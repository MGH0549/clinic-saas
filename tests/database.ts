import Embedded from 'embedded-postgres'
import { randomBytes } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, sql } from '../packages/db/index.ts'
import { migrate } from '../packages/db/migrate.ts'
export async function database(port = 55783) {
  const password = randomBytes(16).toString('hex')
  const pg = new Embedded({
    databaseDir: await mkdtemp(join(tmpdir(), 'clinic-')),
    user: 'postgres',
    password,
    port,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    persistent: false,
    autoRehydrateSymlinks: true,
    onLog: () => {},
    onError: () => {},
  })
  await pg.initialise()
  await pg.start()
  const url = 'postgres://postgres:' + password + '@127.0.0.1:' + port + '/postgres'
  const db = connect(url)
  const stop = async () => {
    await db.destroy()
    await pg.stop()
  }
  try {
    await sql
      .raw(
        "create role app_user login password '" +
          password +
          "'; create role app_platform login password '" +
          password +
          "'; create role app_worker login password '" +
          password +
          "'",
      )
      .execute(db)
    await migrate(url)
    return { db, stop, url: url.replace('//postgres:', '//app_user:') }
  } catch (e) {
    await stop()
    throw e
  }
}
if (import.meta.main) {
  const d = await database()
  await d.stop()
}
