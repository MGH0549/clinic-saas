import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { z } from 'zod'
import { verify } from 'otplib'
import argon from 'argon2'
import { SignJWT, jwtVerify } from 'jose'
import { connect, sql, one, rows, type Tx } from '../../../packages/db/index.ts'
import { check, id, label, cents, time, type Config } from '../../../packages/shared/index.ts'
import { open, hash, token } from '../../../packages/core/identity/index.ts'
import { save } from '../../../packages/core/audit/index.ts'
import { phone } from '../../../packages/core/patients/index.ts'
import { csv } from '../../../packages/core/imports/index.ts'
import type { Delivery } from './access.ts'
import { maintenance, draft, notify } from './renewals.ts'
type Actor = { id: string; email: string; role: string; sid: string }
const base = '/v1/platform',
  cookie = 'owner_refresh',
  opts = { path: base + '/auth', httpOnly: true, secure: true, sameSite: 'strict' as const }
const lead = z.object({
  clinic_name: label,
  contact_name: label,
  phone: label,
  specialty: label,
  doctors_range: label,
  preferred_time: label,
  consent: z.literal(true),
  website: z.literal('').optional(),
})
const plan = z.object({
  plan_id: id,
  interval: z.enum(['monthly', 'annual']).default('monthly'),
  coupon: z.string().max(50).optional(),
  feature_overrides: z
    .partialRecord(
      z.enum(['booking', 'billing', 'patient_file', 'reminders', 'multi_branch']),
      z.boolean(),
    )
    .optional(),
})
const trial = plan.extend({ slug: z.string().regex(/^[a-z][a-z0-9-]{2,49}$/), email: z.email() })
const account = z.object({ email: z.email(), password: z.string().min(1).max(256) })
const settings = z.object({
  trial_days: z.int().min(1).max(365),
  annual_discount_percent: z.int().min(0).max(100),
  vat_percent: z.int().min(0).max(100),
  extra_doctor_price_cents: cents,
  extra_message_price_cents: cents,
  grace_days_after_trial: cents.max(365),
  suspend_after_overdue_days: cents.max(365),
  retention_days_after_cancel: cents.min(1).max(3650),
  message_policy: z.enum(['block_bulk', 'allow_overage']),
})
const coupon = z.object({
  code: label,
  percent_off: cents.max(100),
  max_redemptions: cents.min(1),
  valid_until: time,
  active: z.boolean().default(true),
})
const dashboard = sql`select d.*,s.plan_id,s.status,s.interval,s.price_cents_locked,s.trial_ends_at,s.current_period_end,s.feature_overrides,p.name_ar,p.name_en,p.included_doctors,p.included_messages,usage_for(d.id) usage from directory d left join subscriptions s on s.clinic_id=d.id left join plans p on p.id=s.plan_id`
async function audit(tx: Tx, req: FastifyRequest, actor?: string, target?: string) {
  await sql`insert into platform_audit_logs(actor_platform_admin_id,action,target_type,target_id,ip) values(${actor ?? null},${req.method + ' ' + req.routeOptions.url},${req.routeOptions.url?.split('/')[3]},${target ?? null},${req.ip})`.execute(
    tx,
  )
}
export async function platform(app: FastifyInstance, env: Config, deliver: Delivery) {
  const db = env.DATABASE_URL_PLATFORM ? connect(env.DATABASE_URL_PLATFORM) : null,
    key = env.PLATFORM_JWT_SECRET
  check(!db || (key && key !== env.JWT_ACCESS_SECRET && env.OWNER_APP_BASE_URL), 'PLATFORM_CONFIG')
  function transaction<T>(fn: (tx: Tx) => Promise<T>) {
    check(db && key, 'PLATFORM_UNAVAILABLE', 503)
    return db.transaction().execute(async (tx) => {
      await sql`set local search_path=platform,public`.execute(tx)
      check(
        (await one(tx, sql`select current_user as role`))?.role === 'app_platform',
        'PLATFORM_ROLE',
        503,
      )
      return fn(tx)
    })
  }
  let cached: { until: number; data: object[] } | undefined
  const tick = () =>
    transaction(maintenance).catch(() => app.log.error('Platform maintenance failed'))
  const timer = db ? setInterval(tick, 60000) : undefined
  if (db) void tick()
  app.addHook('onClose', async () => {
    clearInterval(timer)
    await db?.destroy()
  })
  app.get(
    '/v1/public/plans',
    {
      schema: {
        response: {
          200: z.array(
            z.object({
              id,
              name_ar: label,
              name_en: label,
              price_cents: cents,
              currency: label,
              included_doctors: cents,
              included_messages: cents,
              features: z.record(z.string(), z.boolean()),
            }),
          ),
        },
      },
    },
    async () => {
      if (cached && cached.until > Date.now()) return cached.data
      const data = await transaction((tx) =>
        rows(
          tx,
          sql`select id,name_ar,name_en,price_cents,currency,included_doctors,included_messages,features from prices where active order by sort_order`,
        ),
      )
      cached = { data, until: Date.now() + 300000 }
      return data
    },
  )
  app.post(
    '/v1/public/demo-requests',
    {
      schema: { body: lead, response: { 200: z.object({ ok: z.boolean() }) } },
      config: { rateLimit: { max: 8 } },
    },
    async (req) =>
      transaction(async (tx) => {
        const { phone: raw, consent, website, ...data } = lead.parse(req.body)
        const phone_e164 = phone(raw),
          k = req.headers['idempotency-key'],
          digest = hash(JSON.stringify({ ...data, phone_e164 }))
        check(/^\+201[0125]\d{8}$/.test(phone_e164) && consent && !website)
        if (k) {
          check(typeof k === 'string' && k.length <= 128)
          await sql`select pg_advisory_xact_lock(hashtext(${k}))`.execute(tx)
          const prev = await one(tx, sql`select digest from demo_keys where key=${k}`)
          if (prev) {
            check(prev.digest === digest, 'KEY_REUSED', 409)
            return { ok: true }
          }
        }
        await sql`select pg_advisory_xact_lock(hashtextextended(${phone_e164},1))`.execute(tx)
        const old = await one<{ id: string }>(
          tx,
          sql`select id from demo_requests where phone_e164=${phone_e164} and created_at>now()-interval '24 hours' order by created_at desc limit 1 for update`,
        )
        const row = await save(
          tx,
          'demo_requests',
          { ...data, phone_e164, consent_at: new Date() },
          old?.id,
        )
        if (k) await save(tx, 'demo_keys', { key: k, digest, request_id: row.id })
        await save(tx, 'demo_request_events', {
          demo_request_id: row.id,
          type: old ? 'updated' : 'new',
        })
        if (!old) await notify(tx, 'demo', 'owner', null, row.id)
        await audit(tx, req, undefined, row.id)
        return { ok: true }
      }),
  )
  async function decode(t: string | undefined, aud: string) {
    try {
      return (await jwtVerify(t || '', Buffer.from(key!), { audience: aud, algorithms: ['HS256'] }))
        .payload
    } catch {
      check(false, 'UNAUTHORIZED', 401)
    }
  }
  const sign = (aud: string, sub: string, sid: string, expires: number) =>
    new SignJWT({ sid })
      .setSubject(sub)
      .setAudience(aud)
      .setIssuedAt()
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime(expires)
      .sign(Buffer.from(key!))
  const authOpts = { config: { rateLimit: { max: 10 } } }
  app.post(
    base + '/auth/login',
    {
      ...authOpts,
      schema: { body: account, response: { 200: z.object({ challenge: label.or(z.string()) }) } },
    },
    async (req) =>
      transaction(async (tx) => {
        const b = account.parse(req.body),
          a = await one<{ id: string; password_hash: string }>(
            tx,
            sql`select id,password_hash from platform_admins where email=${b.email} and status='active'`,
          )
        check(a && (await argon.verify(a.password_hash, b.password)), 'UNAUTHORIZED', 401)
        await audit(tx, req, a.id)
        return {
          challenge: await sign('platform-mfa', a.id, token(), Math.floor(Date.now() / 1000) + 180),
        }
      }),
  )
  const factor = z.object({ challenge: z.string().max(1500), code: z.string().regex(/^\d{6}$/) })
  for (const action of ['mfa/verify', 'refresh', 'logout']) {
    app.post(
      base + '/auth/' + action,
      { ...authOpts, schema: action === 'mfa/verify' ? { body: factor } : {} },
      async (req, res) =>
        transaction(async (tx) => {
          let session: { id: string; admin: string; expires: Date } | undefined
          const t = token(),
            old = hash(req.cookies[cookie] || '')
          if (action === 'mfa/verify') {
            const b = factor.parse(req.body),
              claim = await decode(b.challenge, 'platform-mfa')
            const a = await one<{ id: string; mfa_secret_enc: string; last_step: string }>(
              tx,
              sql`select id,mfa_secret_enc,last_step from platform_admins where id=${claim.sub} and status='active' for update`,
            )
            const step = Math.floor(Date.now() / 30000)
            check(
              a &&
                Number(a.last_step) < step &&
                (await verify({ secret: open(key!, a.mfa_secret_enc), token: b.code })).valid,
              'UNAUTHORIZED',
              401,
            )
            await sql`update platform_admins set last_step=${step} where id=${a.id}`.execute(tx)
            session = await one(
              tx,
              sql`insert into platform_logins(admin,digest,expires) values(${a.id},${hash(t)},now()+interval '8 hours') returning *`,
            )
          } else {
            check(
              req.headers.origin === env.OWNER_APP_BASE_URL && req.headers['x-requested-with'],
              'CSRF',
              403,
            )
            if (action === 'logout') {
              const row = await one<{ admin: string }>(
                tx,
                sql`delete from platform_logins where digest=${old} returning admin`,
              )
              if (row) await audit(tx, req, row.admin)
              res.clearCookie(cookie, opts)
              return { ok: true }
            }
            session = await one(
              tx,
              sql`update platform_logins l set digest=${hash(t)},touched=now() from platform_admins a where a.id=l.admin and a.status='active' and l.digest=${old} and expires>now() and touched>now()-interval '15 minutes' returning l.*`,
            )
          }
          check(session, 'UNAUTHORIZED', 401)
          await audit(tx, req, session.admin)
          res.setCookie(cookie, t, { ...opts, maxAge: 28800 })
          return {
            accessToken: await sign(
              'platform',
              session.admin,
              session.id,
              Math.min(Math.floor(+session.expires / 1000), Math.floor(Date.now() / 1000) + 600),
            ),
          }
        }),
    )
  }
  type Ctx<T> = { tx: Tx; a: Actor; p: string; b: T; reply: FastifyReply }
  function route<T = undefined>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH',
    path: string,
    roles: string,
    schema: z.ZodType<T> | null,
    fn: (ctx: Ctx<T>) => Promise<unknown>,
  ) {
    app.route({
      method,
      url: base + path,
      schema: {
        security: [{ platform: [] }],
        ...(path.includes(':id') ? { params: z.object({ id }) } : {}),
        ...(schema ? { body: schema } : {}),
      },
      handler: async (req, reply) => {
        const claim = await decode(req.headers.authorization?.replace(/^Bearer /, ''), 'platform')
        return transaction(async (tx) => {
          const a = await one<Actor>(
            tx,
            sql`update platform_logins l set touched=now() from platform_admins a where l.id=${claim.sid} and l.admin=${claim.sub} and l.admin=a.id and expires>now() and touched>now()-interval '15 minutes' and a.status='active' returning a.id,a.email,a.role,l.id sid`,
          )
          check(a, 'UNAUTHORIZED', 401)
          check(a.role === 'owner' || roles.split(' ').includes(a.role), 'FORBIDDEN', 403)
          const p = (req.params as { id: string }).id
          const result = await fn({
            tx,
            a,
            p,
            b: (schema ? schema.parse(req.body) : undefined) as T,
            reply,
          })
          const target = p ?? (result as { id?: unknown })?.id
          await audit(tx, req, a.id, typeof target === 'string' ? target : undefined)
          return result ?? { ok: true }
        })
      },
    })
  }
  const all = 'sales support'
  route('GET', '/me', all, null, async ({ a }) => ({ id: a.id, role: a.role, email: a.email }))
  route('GET', '/catalog', 'sales', null, ({ tx }) =>
    rows(tx, sql`select id,name_ar,name_en from plans where active order by sort_order`),
  )
  route('GET', '/overview', '', null, async ({ tx }) =>
    one(
      tx,
      sql`select count(*) filter(where status='active')::int active,count(*) filter(where status='trial')::int trial,coalesce(sum(price_cents_locked) filter(where status='active'),0) mrr,(select count(*) from demo_requests where status='new') leads,(select coalesce(sum(sms_messages+whatsapp_messages),0) from usage_counters where month=date_trunc('month',now())::date) messages from subscriptions`,
    ),
  )
  route('GET', '/demo-requests', 'sales', null, ({ tx }) =>
    rows(tx, sql`select * from demo_requests order by created_at desc`),
  )
  route('GET', '/demo-requests/:id', 'sales', null, ({ tx, p }) =>
    one(
      tx,
      sql`select d.*,(select jsonb_agg(e order by created_at desc) from demo_request_events e where demo_request_id=d.id) events from demo_requests d where id=${p}`,
    ),
  )
  for (const action of ['', '/schedule', '/notes', '/reject']) {
    route(
      action ? 'POST' : 'PATCH',
      '/demo-requests/:id' + action,
      'sales',
      z
        .object({
          notes: z.string().max(4000).optional(),
          demo_at: time.optional(),
          status: z.enum(['contacted', 'demo_scheduled', 'rejected']).optional(),
          assigned_to: id.optional(),
        })
        .default({}),
      async ({ tx, a, p, b }) => {
        const row = await one(tx, sql`select * from demo_requests where id=${p} for update`)
        check(row && !row.created_clinic_id && row.status !== 'rejected', 'INVALID_STATE', 409)
        if (action === '/schedule') check(b.demo_at)
        const status =
          action === '/schedule'
            ? 'demo_scheduled'
            : action === '/reject'
              ? 'rejected'
              : action === '/notes'
                ? row.status
                : b.status || row.status
        const data = {
          ...b,
          status,
          assigned_to: b.assigned_to || a.id,
          notes: action === '/notes' ? [row.notes, b.notes].filter(Boolean).join('\n') : b.notes,
        }
        await save(tx, 'demo_request_events', {
          demo_request_id: p,
          type: action.slice(1) || status,
          actor: a.id,
          payload: b,
        })
        return save(tx, 'demo_requests', data, p)
      },
    )
  }

  async function provision(
    tx: Tx,
    a: Actor,
    b: z.infer<typeof trial>,
    source: { clinic_name: string; contact_name: string; phone_e164: string },
    request?: string,
  ) {
    const t = token()
    const clinic = await one<{ id: string }>(
      tx,
      sql`select new_clinic(${source.clinic_name},${b.slug},${source.contact_name},${b.email},${source.phone_e164},${await argon.hash(token())},${hash(t)}) id`,
    )
    check(clinic)
    const coupon = b.coupon
      ? await one(
          tx,
          sql`update coupons set redeemed_count=redeemed_count+1 where code=${b.coupon} and active and valid_until>now() and redeemed_count<max_redemptions returning id`,
        )
      : null
    check(!b.coupon || coupon, 'INVALID_COUPON')
    check(
      await one(
        tx,
        sql`insert into subscriptions(clinic_id,plan_id,price_cents_locked,interval,coupon_id,trial_ends_at,current_period_end,feature_overrides) select ${clinic.id},p.id,p.price_cents,${b.interval},${coupon?.id ?? null},now()+make_interval(days=>trial_days),now()+make_interval(days=>trial_days),${a.role === 'owner' ? (b.feature_overrides ?? {}) : {}} from prices p cross join platform_settings where p.id=${b.plan_id} and p.active returning id`,
      ),
      'INVALID_PLAN',
    )
    if (request) {
      await save(
        tx,
        'demo_requests',
        { status: 'trial', created_clinic_id: clinic.id, assigned_to: a.id },
        request,
      )
      await save(tx, 'demo_request_events', {
        demo_request_id: request,
        type: 'trial',
        actor: a.id,
      })
    }
    await deliver({
      email: b.email,
      clinicId: clinic.id,
      link: env.APP_BASE_URL + '/reset?clinic=' + clinic.id + '#' + t,
    })
    return clinic
  }
  route('POST', '/demo-requests/:id/convert', 'sales', trial, async ({ tx, a, p, b }) => {
    const lead = await one<{ clinic_name: string; contact_name: string; phone_e164: string }>(
      tx,
      sql`select * from demo_requests where id=${p} and created_clinic_id is null and status<>'rejected' for update`,
    )
    check(lead, 'INVALID_STATE', 409)
    return provision(tx, a, b, lead, p)
  })
  route(
    'POST',
    '/clinics',
    '',
    trial.extend({ clinic_name: label, contact_name: label, phone: label }),
    ({ tx, a, b }) => provision(tx, a, b, { ...b, phone_e164: phone(b.phone) }),
  )
  route('GET', '/clinics', all, null, ({ tx }) =>
    rows(tx, sql`${dashboard} order by d.created_at desc`),
  )
  route('GET', '/clinics/:id', all, null, async ({ tx, p }) => {
    const row = await one(tx, sql`${dashboard} where d.id=${p}`)
    check(row, 'NOT_FOUND', 404)
    return row
  })
  for (const action of ['resend-invite', 'reset-mfa'])
    route('POST', '/clinics/:id/' + action, '', null, async ({ tx, p }) => {
      const t = token(),
        recover = action === 'reset-mfa'
      const u = await one<{ email: string }>(
        tx,
        sql`select admin_link(${p},${hash(t)},${recover}) email`,
      )
      check(u?.email, 'INVALID_STATE', 409)
      await deliver({
        email: u.email,
        clinicId: p,
        link: env.APP_BASE_URL + (recover ? '/recover' : '/reset') + '?clinic=' + p + '#' + t,
      })
    })
  route(
    'POST',
    '/clinics/:id/extend-trial',
    '',
    z.object({ days: z.int().min(1).max(365) }),
    async ({ tx, p, b }) => {
      check(
        await one(
          tx,
          sql`update subscriptions set status='trial',trial_ends_at=greatest(trial_ends_at,now())+make_interval(days=>${b.days}),current_period_end=greatest(trial_ends_at,now())+make_interval(days=>${b.days}) where clinic_id=${p} and status in ('trial','expired') returning id`,
        ),
        'INVALID_STATE',
        409,
      )
      await sql`update subscription_invoices set status='void' where clinic_id=${p} and status in ('draft','issued','overdue')`.execute(
        tx,
      )
    },
  )
  route('POST', '/clinics/:id/change-plan', '', plan, async ({ tx, p, b }) => {
    check(
      await one(
        tx,
        sql`update subscriptions s set plan_id=d.id,price_cents_locked=d.price_cents,interval=${b.interval},feature_overrides=coalesce(${b.feature_overrides ?? null},s.feature_overrides) from prices d where d.active and d.id=${b.plan_id} and clinic_id=${p} and s.status<>'cancelled' returning s.id`,
      ),
      'INVALID_PLAN',
      409,
    )
    await sql`update subscription_invoices set status='void' where clinic_id=${p} and status='draft'`.execute(
      tx,
    )
  })
  route('POST', '/clinics/:id/suspend', '', z.object({ name: label }), async ({ tx, p, b }) => {
    check(
      await one(
        tx,
        sql`update subscriptions set status='suspended' where clinic_id=${p} and status in ('trial','active','past_due') and exists(select from directory where id=${p} and name=${b.name}) returning id`,
      ),
      'INVALID_STATE',
      409,
    )
  })
  route('POST', '/clinics/:id/resume', '', null, async ({ tx, p }) => {
    check(
      await one(
        tx,
        sql`update subscriptions set status=case when trial_ends_at>now() and trial_ends_at=current_period_end then 'trial' when current_period_end<now() then 'past_due' else 'active' end where clinic_id=${p} and status='suspended' returning id`,
      ),
      'INVALID_STATE',
      409,
    )
  })
  route('POST', '/clinics/:id/cancel', '', z.object({ name: label }), async ({ tx, p, b }) => {
    check(
      await one(
        tx,
        sql`update subscriptions set status='cancelled',cancelled_at=now(),retention_review_at=now()+make_interval(days=>(select retention_days_after_cancel from platform_settings)) where clinic_id=${p} and status='suspended' and exists(select from directory where id=${p} and name=${b.name}) returning id`,
      ),
      'INVALID_STATE',
      409,
    )
  })
  route('GET', '/plans', '', null, ({ tx }) =>
    rows(
      tx,
      sql`select p.*,(select jsonb_agg(h order by effective_from desc) from plan_price_history h where h.plan_id=p.id) history from prices p order by sort_order`,
    ),
  )
  route(
    'PUT',
    '/plans/:id',
    '',
    z
      .object({
        name_ar: label,
        name_en: label,
        included_doctors: cents.min(1),
        included_messages: cents,
        features: z.record(z.string().max(64), z.boolean()),
        active: z.boolean(),
        sort_order: cents,
      })
      .partial(),
    async ({ tx, b, p }) => {
      cached = undefined
      return save(tx, 'plans', b, p)
    },
  )
  route(
    'POST',
    '/plans/:id/price',
    '',
    z.object({ price_cents: cents, effective_from: time, migrate: z.boolean().default(true) }),
    async ({ tx, p, a, b }) => {
      cached = undefined
      return save(tx, 'plan_price_history', { ...b, changed_by: a.id, plan_id: p })
    },
  )
  route('GET', '/settings', '', null, ({ tx }) => one(tx, sql`select * from platform_settings`))
  route('PUT', '/settings', '', settings.partial(), async ({ tx, b }) => {
    const entries = Object.entries(b)
    check(entries.length)
    return one(
      tx,
      sql`update platform_settings set ${sql.join(entries.map(([k, v]) => sql`${sql.ref(k)}=${v}`))} returning *`,
    )
  })
  route('GET', '/coupons', '', null, ({ tx }) =>
    rows(tx, sql`select * from coupons order by valid_until desc`),
  )
  route('POST', '/coupons', '', coupon, ({ tx, b }) => save(tx, 'coupons', b))
  route('PATCH', '/coupons/:id', '', coupon.partial(), ({ tx, b, p }) => save(tx, 'coupons', b, p))
  route('GET', '/subscriptions', '', null, ({ tx }) =>
    rows(tx, sql`select s.*,d.name from subscriptions s join directory d on d.id=s.clinic_id`),
  )
  route('GET', '/subscription-invoices', '', null, ({ tx }) =>
    rows(
      tx,
      sql`select i.*,d.name from subscription_invoices i join directory d on d.id=i.clinic_id order by number desc`,
    ),
  )
  route('POST', '/subscription-invoices', '', z.object({ clinic_id: id }), async ({ tx, b }) => {
    const invoice = await draft(tx, b.clinic_id)
    check(invoice, 'INVALID_STATE', 409)
    return invoice
  })
  for (const action of ['issue', 'mark-paid', 'void', 'send-reminder']) {
    route(
      'POST',
      '/subscription-invoices/:id/' + action,
      '',
      action === 'mark-paid'
        ? z.object({
            method: z.enum(['bank', 'instapay', 'cash']),
            reference: label,
            amount_cents: z.int().nonnegative(),
          })
        : null,
      async ({ tx, p, b, a }) => {
        const i = await one<{ status: string; clinic_id: string; total_cents: string }>(
          tx,
          sql`select * from subscription_invoices where id=${p} for update`,
        )
        check(i && !['paid', 'void'].includes(i.status), 'INVALID_STATE', 409)
        if (action === 'void') return save(tx, 'subscription_invoices', { status: 'void' }, p)
        if (action === 'issue') {
          check(i.status === 'draft', 'INVALID_STATE', 409)
          await save(tx, 'subscription_invoices', { status: 'issued' }, p)
          return notify(tx, 'issued', 'clinic', i.clinic_id, p)
        }
        check(['issued', 'overdue'].includes(i.status), 'INVALID_STATE', 409)
        if (action === 'send-reminder')
          return notify(tx, 'reminder', 'clinic', i.clinic_id, p, Date.now().toString())
        check(Number(i.total_cents) === b.amount_cents, 'INVALID_PAYMENT')
        check(
          await one(
            tx,
            sql`update subscriptions s set status='active',price_cents_locked=i.renewal_price,current_period_start=i.period_start,current_period_end=i.period_end from subscription_invoices i where i.id=${p} and s.clinic_id=i.clinic_id and s.status<>'cancelled' and s.current_period_end=i.period_start returning s.id`,
          ),
          'INVALID_STATE',
          409,
        )
        await save(
          tx,
          'subscription_invoices',
          { method: b.method, reference: b.reference, status: 'paid', paid_at: new Date() },
          p,
        )
        await sql`with c as (update demo_requests set status='converted' where created_clinic_id=${i.clinic_id} and status='trial' returning id) insert into demo_request_events(demo_request_id,actor,type) select id,${a.id},'converted' from c`.execute(
          tx,
        )
      },
    )
  }
  route('GET', '/support-requests', 'support', null, ({ tx }) =>
    rows(
      tx,
      sql`select r.*,d.name,s.id session_id,s.ended_at from support_access_requests r join directory d on r.clinic_id=d.id left join support_sessions s on s.request_id=r.id order by r.created_at desc`,
    ),
  )
  route(
    'POST',
    '/support-requests',
    'support',
    z.object({
      clinic_id: id,
      reason: label,
      scope: z.enum(['read', 'write']).default('read'),
      duration_minutes: z.int().min(1).max(1440),
    }),
    async ({ tx, a, b }) => {
      const row = await save(tx, 'support_access_requests', { ...b, requested_by: a.id })
      await notify(tx, 'support', 'clinic', b.clinic_id, row.id)
      return row
    },
  )
  route(
    'POST',
    '/support-sessions',
    'support',
    z.object({ request_id: id }),
    async ({ tx, a, b }) => {
      const r = await one<{ clinic_id: string; scope: string; expires_at: Date }>(
        tx,
        sql`select * from support_access_requests where id=${b.request_id} and requested_by=${a.id} and status='approved' and expires_at>now() for update`,
      )
      check(r, 'FORBIDDEN', 403)
      const s = await save(tx, 'support_sessions', {
        request_id: b.request_id,
        platform_admin_id: a.id,
      })
      return {
        id: s.id,
        accessToken: await new SignJWT({
          act: a.id,
          sid: s.id,
          clinic_id: r.clinic_id,
          read_only: r.scope === 'read',
          role: 'clinic_admin',
        })
          .setAudience('staff')
          .setIssuedAt()
          .setExpirationTime(
            Math.min(Math.floor(+r.expires_at / 1000), Math.floor(Date.now() / 1000) + 900),
          )
          .setProtectedHeader({ alg: 'HS256' })
          .sign(Buffer.from(env.JWT_ACCESS_SECRET)),
      }
    },
  )
  route('POST', '/support-sessions/:id/end', 'support', null, async ({ tx, p, a }) => {
    check(
      await one(
        tx,
        sql`update support_sessions set ended_at=now() where id=${p} and platform_admin_id=${a.id} and ended_at is null returning id`,
      ),
      'INVALID_STATE',
      409,
    )
  })
  for (const exp of [false, true])
    route(
      exp ? 'POST' : 'GET',
      exp ? '/audit/export' : '/audit',
      '',
      null,
      async ({ tx, reply }) => {
        const data = await rows(
          tx,
          sql`select l.*,a.email from platform_audit_logs l left join platform_admins a on a.id=l.actor_platform_admin_id order by l.created_at desc limit 10000`,
        )
        if (exp) {
          reply.type('text/csv; charset=utf-8')
          return csv(data)
        }
        return data
      },
    )
}
