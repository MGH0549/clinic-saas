import { sql, one, rows, type Tx } from '../../../packages/db/index.ts'
import { check, type Actor } from '../../../packages/shared/index.ts'
import { member } from '../../../packages/core/identity/index.ts'
import { z } from 'zod'
import type { Register } from './container.ts'
export async function staffActor(
  tx: Tx,
  auth: Actor & { sid?: string; act?: string; read_only?: boolean },
  path: string,
  method: string,
) {
  if (!auth.act) return member(tx, auth.user_id)
  const s = await one(tx, sql`select platform.session_scope(${auth.sid},${auth.act}) scope`)
  check(s?.scope, 'UNAUTHORIZED', 401)
  check(method === 'GET' || (s.scope === 'write' && !auth.read_only), 'FORBIDDEN', 403)
  check(
    !/^\/(me\/|users|settings|whatsapp|support|subscription|exports|imports|queue\/devices|audit)/.test(
      path,
    ) && !path.includes('attachments'),
    'FORBIDDEN',
    403,
  )
  await sql`insert into audit_logs(actor_role,action,meta) values('support',${method + ' ' + path},${{ platform_admin_id: auth.act, session_id: auth.sid }})`.execute(
    tx,
  )
  return { ...auth, user_id: auth.act, support: true, mfa_due: false }
}
export async function enforce(
  tx: Tx,
  path: string,
  method: string,
  body: unknown,
  doctorId?: string,
) {
  const policy = await one<{ status: string; features: Record<string, boolean>; doctors: number }>(
    tx,
    sql`select * from platform.policy()`,
  )
  if (!policy) return
  if (['suspended', 'expired', 'cancelled'].includes(policy.status)) {
    check(!path.startsWith('/public/'), 'TEMPORARILY_UNAVAILABLE', 423)
    check(
      method === 'GET' ||
        path.startsWith('/me/mfa') ||
        path.endsWith('/revoke') ||
        path === '/whatsapp/disconnect' ||
        path === '/whatsapp/pause',
      'READ_ONLY',
      423,
    )
  }
  const feature = /^\/(invoices|expenses|closings|reports)/.test(path)
    ? 'billing'
    : /^\/(visits|prescriptions)|^\/patients\/[^/]+\/(history|attachments|timeline)/.test(path)
      ? 'patient_file'
      : path.endsWith('/remind')
        ? 'reminders'
        : path.startsWith('/public/') || (path === '/appointments' && method === 'POST')
          ? 'booking'
          : ''
  if (feature) check(policy.features[feature] !== false, 'FEATURE_DISABLED', 403)
  if (
    /^\/doctors(\/:id)?$/.test(path) &&
    method !== 'GET' &&
    (body as { active?: boolean }).active !== false
  ) {
    await sql`select pg_advisory_xact_lock(hashtext(app_clinic_id()::text))`.execute(tx)
    check(
      await one(
        tx,
        sql`select 1 where (select count(*) from doctors where active and id is distinct from ${doctorId ?? null})<${policy.doctors}`,
      ),
      'DOCTOR_LIMIT',
      409,
    )
  }
}
export function clinicPlatform(r: Register) {
  r(
    'GET',
    '/subscription',
    'admin',
    null,
    async ({ tx }) =>
      (await one(tx, sql`select platform.current_subscription() data`))?.data ?? {
        status: 'unmanaged',
      },
  )
  r('GET', '/support-requests', 'admin', null, async ({ tx }) =>
    (await rows(tx, sql`select platform.requests() data`)).map((x) => x.data),
  )
  for (const [action, status] of [
    ['approve', 'approved'],
    ['deny', 'denied'],
    ['revoke', 'revoked'],
  ]) {
    r(
      'POST',
      '/support-requests/:id/' + action,
      'admin',
      action === 'approve' ? z.object({ write: z.boolean().default(false) }) : null,
      async ({ tx, p, a, b }) => {
        check(
          (
            await one(
              tx,
              sql`select platform.decide(${p.id},${a.user_id},${status},${b?.write ?? false}) ok`,
            )
          )?.ok,
          'INVALID_STATE',
          409,
        )
      },
    )
  }
}
