import type { FastifyInstance } from 'fastify'
import { timingSafeEqual, randomUUID } from 'node:crypto'
import { check } from '../../../packages/shared/index.ts'
import { hash } from '../../../packages/core/identity/index.ts'
import { one, sql, type DB, poolStats } from '../../../packages/db/index.ts'
export function operations(app: FastifyInstance, db: DB) {
  const counters = new Map<string, { n: number; ms: number }>()
  app.addHook('onResponse', async (req, res) => {
    const path = req.routeOptions.url ?? 'unknown'
    const k = req.method + ' ' + path + ' ' + res.statusCode
    const v = counters.get(k) ?? { n: 0, ms: 0 }
    v.n++
    v.ms += res.elapsedTime
    counters.set(k, v)
    if (res.statusCode >= 500 && process.env.SENTRY_DSN) {
      const dsn = new URL(process.env.SENTRY_DSN),
        id = randomUUID().replaceAll('-', '')
      const project = dsn.pathname.split('/').pop()
      const body =
        [
          { event_id: id, dsn: dsn.toString() },
          { type: 'event' },
          {
            event_id: id,
            level: 'error',
            platform: 'node',
            message: 'HTTP ' + res.statusCode,
            tags: { route: path, request_id: req.id },
          },
        ]
          .map((x) => JSON.stringify(x))
          .join('\n') + '\n'
      void fetch(dsn.origin + '/api/' + project + '/envelope/', {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(3000),
        headers: {
          'Content-Type': 'application/x-sentry-envelope',
          'X-Sentry-Auth': 'Sentry sentry_version=7,sentry_key=' + dsn.username,
        },
      }).catch(() => {})
    }
  })
  app.get('/metrics', { schema: { hide: true } }, async (req) => {
    const secret = process.env.METRICS_TOKEN
    check(
      secret &&
        secret.length >= 32 &&
        timingSafeEqual(
          Buffer.from(hash('Bearer ' + secret)),
          Buffer.from(hash(req.headers.authorization ?? '')),
        ),
      'UNAUTHORIZED',
      401,
    )
    return {
      http: Object.fromEntries(counters),
      pool: poolStats(db),
      queues: await one(db, sql`select * from queue_metrics()`),
    }
  })
}
