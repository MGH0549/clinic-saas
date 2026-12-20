import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import type { Redis } from 'ioredis'
import { one, sql, withClinic, type DB } from '../../../packages/db/index.ts'
import { check, label, id } from '../../../packages/shared/index.ts'
import { save } from '../../../packages/core/audit/index.ts'
import { hash, token, authenticate, member } from '../../../packages/core/identity/index.ts'
import { tickets, today, arrive } from '../../../packages/core/queue/index.ts'
import { transition } from '../../../packages/core/scheduling/index.ts'
import type { Register } from './container.ts'
export function queue(r: Register, app: FastifyInstance, db: DB, redis: Redis, key: string) {
  const streams = new Set<import('node:http').ServerResponse>()
  app.addHook('preClose', async () => {
    for (const stream of streams) stream.end()
  })
  r('POST', '/queue/devices', 'admin', null, async ({ tx }) => {
    const t = token()
    return { id: (await save(tx, 'devices', { token_hash: hash(t) })).id, token: t }
  })
  r('POST', '/queue/devices/:id/revoke', 'admin', null, async ({ tx, p }) => {
    await save(tx, 'devices', { revoked_at: new Date() }, p.id)
  })
  r(
    'POST',
    '/queue/arrive',
    'billing',
    z.object({ patientId: id.optional(), appointmentId: id.optional() }),
    ({ tx, a, b }) => arrive(tx, a, b),
  )
  r('GET', '/queue/today', 'staff', null, ({ tx }) => tickets(tx, false))
  for (const [action, status, previous] of [
    ['call', 'called', 'waiting'],
    ['start', 'in_visit', 'called'],
    ['done', 'done', 'in_visit'],
    ['skip', 'skipped', 'called'],
  ]) {
    r(
      'POST',
      '/queue/:id/' + action,
      'billing',
      action === 'call' ? z.object({ counter: label }) : null,
      async ({ tx, p, b, a }) => {
        const row = await one<{ appointment_id: string }>(
          tx,
          sql`update queue_tickets set status=${status},counter=coalesce(${b?.counter ?? null},counter) where id=${p.id} and status=${previous} and business_date=${today} returning *`,
        )
        check(row, 'INVALID_TRANSITION', 409)
        if (row.appointment_id && ['start', 'done'].includes(action))
          await transition(tx, row.appointment_id, action === 'done' ? 'completed' : 'in_visit', a)
        return row
      },
    )
  }
  app.addHook('onResponse', async (req, res) => {
    if (
      req.method === 'POST' &&
      (req.url.startsWith('/v1/queue/') || req.url.startsWith('/v1/appointments/')) &&
      res.statusCode === 200
    )
      void redis.publish('queue-change', 'refresh').catch(() => {})
  })
  for (const tv of [true, false])
    app.get(
      tv ? '/v1/public/clinics/:slug/tv-stream' : '/v1/queue/stream',
      {
        schema: tv
          ? { params: z.object({ slug: label }), querystring: z.object({ token: label }) }
          : { security: [{ staff: [] }] },
      },
      async (req, res) => {
        const auth = tv ? null : await authenticate(key, req.headers.authorization)
        const cid =
          auth?.clinic_id ??
          (
            await one<{ id: string }>(
              db,
              sql`select public_clinic(${(req.params as { slug: string }).slug}) id`,
            )
          )?.id
        check(cid, 'UNAUTHORIZED', 401)
        const read = () =>
          withClinic(db, cid, async (tx) => {
            if (auth) {
              const a = await member(tx, auth.user_id)
              check(a && !a.mfa_due && auth.exp! > Date.now() / 1000, 'UNAUTHORIZED', 401)
            } else
              check(
                await one(
                  tx,
                  sql`select id from devices where token_hash=${hash((req.query as { token: string }).token)} and revoked_at is null`,
                ),
                'UNAUTHORIZED',
                401,
              )
            return JSON.stringify(await tickets(tx, tv))
          })
        const initial = await read()
        res.hijack()
        const stream = res.raw
        for (const [k, v] of Object.entries(res.getHeaders()))
          if (v !== undefined) stream.setHeader(k, v)
        stream.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-store',
          'X-Accel-Buffering': 'no',
        })
        let last = req.headers['last-event-id']
        function send(data: string) {
          const id = hash(data)
          if (last !== id) {
            stream.write('id: ' + id + '\ndata: ' + data + '\n\n')
            last = id
          } else stream.write(': heartbeat\n\n')
        }
        streams.add(stream)
        send(initial)
        const sub = redis.duplicate()
        const update = () =>
          read()
            .then(send)
            .catch(() => stream.end())
        sub.on('error', () => {})
        sub.on('message', update)
        void sub.subscribe('queue-change').catch(() => {})
        const timer = setInterval(update, 15000)
        stream.once('close', () => {
          streams.delete(stream)
          clearInterval(timer)
          sub.disconnect()
        })
      },
    )
}
