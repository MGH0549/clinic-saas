import { sendLink, type Delivery } from './access.ts'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import argon from 'argon2'
import { sql, one, withClinic, type DB } from '../../../packages/db/index.ts'
import { check, id, label, type Config } from '../../../packages/shared/index.ts'
import { member, hash, token } from '../../../packages/core/identity/index.ts'
import { record } from '../../../packages/core/audit/index.ts'
export function passwords(app: FastifyInstance, db: DB, env: Config, deliver: Delivery) {
  const request = z.object({ clinicId: id, email: z.email() })
  const reset = request.extend({ token: label, password: z.string().min(12).max(256) })
  app.post(
    '/v1/auth/password/forgot',
    { schema: { body: request }, config: { rateLimit: { max: 5 } } },
    async (req) => {
      const { clinicId, email } = request.parse(req.body)
      const endpoint = process.env.RESET_DELIVERY_URL,
        secret = process.env.RESET_DELIVERY_SECRET
      check(
        deliver !== sendLink || (endpoint?.startsWith('https://') && secret),
        'RESET_UNAVAILABLE',
        503,
      )
      const t = token()
      const send = await withClinic(db, clinicId, async (tx) => {
        const u = await one<{ id: string }>(tx, sql`select find_login_user(${email}) id`)
        if (!u?.id || !(await member(tx, u.id))) return false
        await sql`update users set reset_hash=${hash(t)},reset_until=now()+interval '15 minutes' where id=${u.id}`.execute(
          tx,
        )
        return true
      })
      if (send)
        void deliver({ email, clinicId, link: env.APP_BASE_URL + '/reset#' + t }).catch(() =>
          req.log.error('RESET_DELIVERY_FAILED'),
        )
      return { ok: true }
    },
  )
  app.post(
    '/v1/auth/password/reset',
    { schema: { body: reset }, config: { rateLimit: { max: 5 } } },
    async (req) => {
      const b = reset.parse(req.body)
      return withClinic(db, b.clinicId, async (tx) => {
        const u = await one<{ id: string }>(
          tx,
          sql`select id from users where email=${b.email} and reset_hash=${hash(b.token)} and reset_until>now() for update`,
        )
        check(u, 'INVALID_TOKEN')
        const a = await member(tx, u.id)
        check(a, 'INVALID_TOKEN')
        await sql`update users set password_hash=${await argon.hash(b.password)},reset_hash=null,reset_until=null,failures=0,locked_until=null where id=${u.id}`.execute(
          tx,
        )
        await sql`update refresh_tokens set revoked_at=now() where user_id=${u.id}`.execute(tx)
        await record(tx, a, 'password.reset', u.id)
        return { ok: true }
      })
    },
  )
}
