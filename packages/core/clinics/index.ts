import argon from 'argon2'
import { z } from 'zod'
import { connect, sql, one } from '../../db/index.ts'
export async function provision() {
  const e = z
    .object({
      DATABASE_URL_MIGRATE: z.url(),
      CLINIC_NAME: z.string().min(1),
      CLINIC_SLUG: z.string().regex(/^[a-z0-9-]+$/),
      ADMIN_EMAIL: z.email(),
      ADMIN_PASSWORD: z.string().min(12),
    })
    .parse(process.env)
  const db = connect(e.DATABASE_URL_MIGRATE)
  try {
    await db.transaction().execute(async (tx) => {
      const c = await one(
        tx,
        sql`insert into clinics(name,slug) values(${e.CLINIC_NAME},${e.CLINIC_SLUG}) returning id`,
      )
      const u = await one(
        tx,
        sql`insert into users(email,name,password_hash) values(${e.ADMIN_EMAIL},'Admin',${await argon.hash(e.ADMIN_PASSWORD)}) returning id`,
      )
      await sql`select set_config('app.clinic_id',${c!.id},true)`.execute(tx)
      await sql`insert into memberships(user_id,role) values(${u!.id},'clinic_admin')`.execute(tx)
      console.info('Clinic ID', c!.id)
    })
  } finally {
    await db.destroy()
  }
}
if (import.meta.main) await provision()
