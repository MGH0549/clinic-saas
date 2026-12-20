import { platform } from './platform.ts'
import { staffActor, enforce, clinicPlatform } from './entitlements.ts'
import { linkedRoutes } from './linked.ts'
import { hooks } from './hooks.ts'
import { queue } from './queue.ts'
import { access, sendLink, type Delivery } from './access.ts'
import { passwords } from './passwords.ts'
import { availabilityCache } from '../../../packages/db/cache.ts'
import { bookingChecks, limiter } from './limits.ts'
import { operations } from './operations.ts'
import { responses } from './responses.ts'
import { files } from './files.ts'
import Fastify from 'fastify'
import swagger from '@fastify/swagger'
import swaggerUI from '@fastify/swagger-ui'
import helmet from '@fastify/helmet'
import cors from '@fastify/cors'
import cookie from '@fastify/cookie'
import rate from '@fastify/rate-limit'
import multipart from '@fastify/multipart'
import sensible from '@fastify/sensible'
import {
  jsonSchemaTransform,
  validatorCompiler,
  serializerCompiler,
} from 'fastify-type-provider-zod'
import { Redis } from 'ioredis'
import { z } from 'zod'
import { connect, one, sql, withClinic, type Tx } from '../../../packages/db/index.ts'
import {
  Failure,
  check,
  id,
  label,
  type Config,
  type Actor,
} from '../../../packages/shared/index.ts'
import {
  authenticate,
  requirePermission,
  login,
  rotate,
  mfa,
  hash,
  type Permission,
} from '../../../packages/core/identity/index.ts'
import { record } from '../../../packages/core/audit/index.ts'
import { setup } from './setup.ts'
import { booking } from './booking.ts'
import { records } from './records.ts'
import { finance } from './finance.ts'
type Context<T> = {
  tx: Tx
  a: Actor
  b: T
  p: Record<string, string>
  cid: string
  key: string
  file?: () => Promise<{ buffer: Buffer; xlsx: boolean }>
}
export type Register = <T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  path: string,
  permission: Permission | 'public',
  schema: z.ZodType<T> | null,
  handler: (c: Context<T>) => Promise<unknown>,
) => void
export const page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: id.optional(),
})
export async function build(env: Config, deliver: Delivery = sendLink) {
  const app = Fastify({
    logController: new Fastify.LogController({ disableRequestLogging: true }),
    logger: {
      level: env.LOG_LEVEL,
      redact: [
        'req',
        'res',
        'authorization',
        'cookie',
        'password',
        'phone',
        'name',
        'body',
        'token',
        '*.password',
        '*.token',
      ],
    },
  })
  const db = connect(env.DATABASE_URL),
    key = env.JWT_ACCESS_SECRET
  const limit = limiter(),
    cache = availabilityCache(env.DATABASE_URL)
  const redis = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 0,
    connectTimeout: 1500,
    commandTimeout: 2000,
  })
  redis.on('error', () => {})
  app.addHook('onClose', async () => {
    redis.disconnect()
    await cache.close()
    await db.destroy()
  })
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  app.addHook('onRoute', (route) => {
    if (!route.schema?.hide) {
      const [, first, second] = route.url.split('/')
      const group = first === 'v1' ? second : first === 'webhooks' ? first : 'health'
      route.schema = { ...route.schema, tags: [group] }
    }
  })
  await app.register(swagger, {
    openapi: {
      info: { title: 'Clinic API', version: '1.0.0' },
      components: {
        securitySchemes: {
          platform: {
            type: 'http',
            scheme: 'bearer',
            description: 'Owner console token returned by platform MFA verification',
          },
          staff: { type: 'http', scheme: 'bearer' },
        },
      },
    },
    transform: jsonSchemaTransform,
  })
  await app.register(helmet)
  await app.register(cors, {
    origin: [
      env.APP_BASE_URL,
      env.PUBLIC_BOOKING_BASE_URL,
      env.OWNER_APP_BASE_URL || env.APP_BASE_URL,
    ],
    credentials: true,
  })
  await app.register(sensible)
  await app.register(cookie)
  await app.register(multipart, { limits: { fileSize: 10485760, files: 1 } })
  await app.register(rate, { max: env.NODE_ENV === 'test' ? 100000 : 120, timeWindow: 60000 })
  app.setErrorHandler((err, req, res) => {
    const e = err as { code?: string; statusCode?: number }
    const status =
      err instanceof Failure
        ? err.status
        : e.code === '23P01' || e.code === '23505'
          ? 409
          : e.code?.startsWith('23') || e.code?.startsWith('22')
            ? 400
            : (e.statusCode ?? 500)
    const code =
      err instanceof Failure
        ? err.code
        : e.code === '23P01'
          ? 'SLOT_TAKEN'
          : status === 401
            ? 'UNAUTHORIZED'
            : status === 409
              ? 'CONFLICT'
              : status === 429
                ? 'RATE_LIMIT'
                : status >= 500
                  ? 'INTERNAL'
                  : 'INVALID_REQUEST'
    if (status >= 500)
      req.log.error({ code, requestId: req.id, route: req.routeOptions.url, dbCode: e.code })
    res.code(status).send({ error: { code, message: code, details: {} } })
  })
  app.setNotFoundHandler(() => {
    throw new Failure('NOT_FOUND', 404)
  })
  app.get('/healthz', async () => ({ ok: true }))
  app.get('/readyz', async () => {
    try {
      await Promise.all([sql`select 1`.execute(db), redis.ping()])
      return { ok: true }
    } catch {
      throw new Failure('UNAVAILABLE', 503)
    }
  })
  const credentials = z.object({
    clinicId: id,
    email: z.email(),
    password: z.string().min(1).max(256),
    code: label.optional(),
  })
  for (const action of ['login', 'mfa/verify', 'refresh', 'logout']) {
    const initial = action === 'login' || action === 'mfa/verify'
    app.post(
      '/v1/auth/' + action,
      {
        config: { rateLimit: { max: 10 } },
        schema: {
          ...(initial ? { body: credentials } : {}),
          response: {
            200:
              action === 'logout'
                ? z.object({ ok: z.literal(true) })
                : z.object({ accessToken: z.string() }),
          },
        },
      },
      async (req, res) => {
        const t = req.cookies.refresh ?? '',
          body = initial ? credentials.parse(req.body) : null
        if (body) limit(body.email.toLowerCase(), 10)
        if (!initial)
          check(
            req.headers.origin === env.APP_BASE_URL && req.headers['x-requested-with'],
            'CSRF',
            403,
          )
        const cid =
          body?.clinicId ??
          (
            await one<{ tenant: string }>(
              db,
              sql`select tenant from refresh_tokens where token_hash=${hash(t)}`,
            )
          )?.tenant
        check(cid, 'UNAUTHORIZED', 401)
        const r = await withClinic(db, cid, (tx) =>
          body ? login(tx, key, body) : rotate(tx, key, t, action === 'logout'),
        )
        if (action === 'logout') {
          res.clearCookie('refresh', { path: '/v1/auth' })
          return { ok: true }
        }
        check(r, 'UNAUTHORIZED', 401)
        res.setCookie('refresh', r.refresh, {
          path: '/v1/auth',
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          maxAge: 2592000,
        })
        return { accessToken: r.access }
      },
    )
  }
  const route: Register = (method, path, permission, schema, handler) => {
    const pub = permission === 'public',
      params = z.object(
        Object.fromEntries(
          [...path.matchAll(/:(\w+)/g)].map(([, k]) => [
            k,
            ['token', 'slug'].includes(k) ? label : k === 'date' ? z.iso.date() : id,
          ]),
        ),
      )
    app.route({
      method,
      url: '/v1' + path,
      schema: {
        params,
        ...responses(path, method),
        ...(schema ? { [method === 'GET' ? 'querystring' : 'body']: schema } : {}),
        security: pub ? [] : [{ staff: [] }],
      },
      handler: async (req, reply) => {
        if (
          path === '/patients' &&
          method === 'GET' &&
          typeof req.headers['x-patient-search'] === 'string'
        ) {
          try {
            ;(req.query as { q: string }).q = decodeURIComponent(req.headers['x-patient-search'])
          } catch {
            throw new Failure('INVALID_REQUEST')
          }
        }
        if (path.startsWith('/whatsapp/')) reply.header('Cache-Control', 'private, no-store')
        const p = params.parse(req.params),
          b = schema ? schema.parse(method === 'GET' ? req.query : req.body) : undefined
        const auth = pub ? null : await authenticate(key, req.headers.authorization)
        const cid =
          auth?.clinic_id ??
          (
            await one<{ cid: string }>(
              db,
              p.slug
                ? sql`select public_clinic(${p.slug}) cid`
                : sql`select token_clinic(${hash(p.token)}) cid`,
            )
          )?.cid
        check(cid, 'NOT_FOUND', 404)
        if (pub && p.slug && method === 'POST')
          await bookingChecks(b, cid, limit, req.headers['x-turnstile-token'])
        const execute = () =>
          withClinic(db, cid, async (tx) => {
            const a = auth ? await staffActor(tx, auth, path, method) : null
            await enforce(tx, path, method, b, p.id)
            if (permission !== 'public') {
              check(a && a.role === auth?.role, 'UNAUTHORIZED', 401)
              requirePermission(a, permission)
              check(
                !a.support ||
                  !['/users', '/exports', '/queue/devices'].some((prefix) =>
                    path.startsWith(prefix),
                  ),
                'FORBIDDEN',
                403,
              )
              check(!a.mfa_due || path === '/me' || path.startsWith('/me/mfa'), 'MFA_REQUIRED', 403)
            }
            const scope = path + JSON.stringify(p) + (a?.user_id ?? ''),
              k = req.headers['idempotency-key']
            const idem =
              k &&
              method === 'POST' &&
              (path.endsWith('/appointments') ||
                permission === 'billing' ||
                path.startsWith('/invoices'))
            const digest = hash(JSON.stringify(b ?? null))
            if (idem) {
              check(typeof k === 'string' && k.length <= 128)
              await sql`select pg_advisory_xact_lock(hashtext(${cid + scope + k}))`.execute(tx)
              await sql`delete from idempotency_keys where created_at<now()-interval '24 hours'`.execute(
                tx,
              )
              const old = await one(
                tx,
                sql`select * from idempotency_keys where scope=${scope} and key=${k}`,
              )
              if (old) {
                check(old.request_hash === digest, 'KEY_REUSED', 409)
                return old.result
              }
            }
            const result = (await handler({
              tx,
              a: a!,
              p,
              cid,
              key,
              b: b!,
              file: async () => {
                const file = await req.file()
                check(file && /\.(csv|xlsx)$/i.test(file.filename))
                return { buffer: await file.toBuffer(), xlsx: /\.xlsx$/i.test(file.filename) }
              },
            })) ?? { ok: true }
            if (
              method !== 'GET' ||
              path.startsWith('/patients') ||
              path.startsWith('/visits') ||
              path.startsWith('/prescriptions')
            )
              await record(
                tx,
                a?.support ? null : (a ?? null),
                method + ' ' + path,
                p.id ?? (result as { id?: string }).id,
              )
            if (idem) {
              const safe = { ...(result as object), token: undefined, manageToken: undefined }
              await sql`insert into idempotency_keys(scope,key,request_hash,response_hash,result) values(${scope},${k},${digest},${hash(JSON.stringify(result))},${safe})`.execute(
                tx,
              )
            }
            req.log.info({ requestId: req.id, clinicId: cid, userId: a?.user_id, route: path })
            if (path.endsWith('.csv')) reply.type('text/csv; charset=utf-8')
            return JSON.parse(JSON.stringify(result))
          })
        if (pub && path.endsWith('/availability')) {
          await withClinic(db, cid, (tx) => enforce(tx, path, method, b))
          return cache.get(cid + ':' + JSON.stringify(b), execute)
        }
        return execute()
      },
    })
  }
  route('GET', '/me', 'staff', null, async ({ a }) => a)
  route('POST', '/me/mfa/enroll', 'staff', null, ({ tx, a }) => mfa(tx, key, a))
  route(
    'POST',
    '/me/mfa/confirm',
    'staff',
    z.object({ code: z.string().regex(/^\d{6}$/) }),
    ({ tx, a, b }) => mfa(tx, key, a, b.code),
  )
  operations(app, db)
  passwords(app, db, env, deliver)
  access(route, app, db, env, deliver)
  files(route)
  queue(route, app, db, redis, key)
  linkedRoutes(app, db, env, route)
  hooks(app, db, route)
  await platform(app, env, deliver)
  clinicPlatform(route)
  setup(route)
  booking(route)
  records(route)
  finance(route)
  if (env.NODE_ENV === 'development') {
    await app.register(swaggerUI, {
      routePrefix: '/swagger',
      staticCSP: true,
      uiConfig: { docExpansion: 'none', filter: true, deepLinking: true, validatorUrl: null },
    })
  }
  return app
}
