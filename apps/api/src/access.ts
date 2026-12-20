import { z } from 'zod'
import argon from 'argon2'
import { generateSecret, verify } from 'otplib'
import { sql, one, withClinic, type DB } from '../../../packages/db/index.ts'
import { check, id, label, role, type Config } from '../../../packages/shared/index.ts'
import { token, hash, seal, open, member } from '../../../packages/core/identity/index.ts'
import { record, save } from '../../../packages/core/audit/index.ts'
import type { Register } from './container.ts'
import type { FastifyInstance } from 'fastify'

export type Delivery = (data: { email: string; clinicId: string; link: string }) => Promise<void>
export const sendLink: Delivery = async (data) => {
  const url = process.env.RESET_DELIVERY_URL,
    secret = process.env.RESET_DELIVERY_SECRET
  check(url?.startsWith('https://') && secret, 'RESET_UNAVAILABLE', 503)
  const res = await fetch(url!, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  })
  check(res.ok, 'RESET_UNAVAILABLE', 503)
}

export function access(r: Register, app: FastifyInstance, db: DB, env: Config, deliver: Delivery) {
  r(
    'POST',
    '/users/invite',
    'admin',
    z.object({ name: label, email: z.email(), role }),
    async ({ tx, cid, b }) => {
      const password_hash = await argon.hash(token()),
        t = token()
      const user = await save(tx, 'users', { name: b.name, email: b.email, password_hash })
      await save(tx, 'memberships', { user_id: user.id, role: b.role })
      await sql`update users set reset_hash=${hash(t)},reset_until=now()+interval '24 hours' where id=${user.id}`.execute(
        tx,
      )
      await deliver({ email: b.email, clinicId: cid, link: env.APP_BASE_URL + '/reset#' + t })
    },
  )
  r('POST', '/users/:id/recover', 'admin', null, async ({ tx, cid, p, a }) => {
    check(p.id !== a.user_id, 'FORBIDDEN', 403)
    const target = await one<{ email: string }>(
      tx,
      sql`select u.email from users u join memberships m on u.id=m.user_id where u.id=${p.id} and m.active and u.mfa_enabled and not u.platform_admin and u.status='active' for update of m`,
    )
    check(target, 'INVALID_STATE', 409)
    const t = token()
    await sql`update memberships set recovery_hash=${hash(t)},recovery_until=now()+interval '15 minutes',pending_secret=null where user_id=${p.id}`.execute(
      tx,
    )
    await deliver({ email: target.email, clinicId: cid, link: env.APP_BASE_URL + '/recover#' + t })
  })
  const schema = z.object({
    clinicId: id,
    email: z.email(),
    password: z.string().min(1).max(256),
    token: label,
    code: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
  })
  app.post(
    '/v1/auth/recover',
    {
      schema: {
        body: schema,
        response: {
          200: z.union([z.object({ secret: label }), z.object({ codes: z.array(label) })]),
        },
      },
      config: { rateLimit: { max: 5 } },
    },
    async (req) => {
      const b = schema.parse(req.body)
      return withClinic(db, b.clinicId, async (tx) => {
        const u = await one<{ id: string; password_hash: string; pending_secret: string }>(
          tx,
          sql`select u.id,u.password_hash,m.pending_secret from users u join memberships m on u.id=m.user_id where u.email=${b.email} and m.recovery_hash=${hash(b.token)} and m.recovery_until>now() and m.active and u.mfa_enabled and not u.platform_admin and (u.locked_until is null or u.locked_until<now()) for update of m,u`,
        )
        check(u && (await argon.verify(u.password_hash, b.password)), 'UNAUTHORIZED', 401)
        const actor = await member(tx, u.id)
        check(actor, 'UNAUTHORIZED', 401)
        if (!b.code) {
          const secret = generateSecret()
          await sql`update memberships set pending_secret=${seal(env.JWT_ACCESS_SECRET, secret)} where user_id=${u.id}`.execute(
            tx,
          )
          return { secret }
        }
        check(
          u.pending_secret &&
            (await verify({ secret: open(env.JWT_ACCESS_SECRET, u.pending_secret), token: b.code }))
              .valid,
          'INVALID_OTP',
        )
        const codes = Array.from({ length: 10 }, () => token().slice(0, 16))
        await sql`update users set mfa_secret_enc=${u.pending_secret},last_totp=${Math.floor(Date.now() / 30000)},recovery=${codes.map(hash)} where id=${u.id}`.execute(
          tx,
        )
        await sql`update memberships set pending_secret=null,recovery_hash=null,recovery_until=null where user_id=${u.id}`.execute(
          tx,
        )
        await sql`update refresh_tokens set revoked_at=now() where user_id=${u.id}`.execute(tx)
        await record(tx, actor, 'mfa.recovered', u.id)
        return { codes }
      })
    },
  )
}
