import { randomBytes, createHash, createCipheriv, createDecipheriv, randomUUID } from 'node:crypto'
import { SignJWT, jwtVerify } from 'jose'
import { generateSecret, verify } from 'otplib'
import argon from 'argon2'
import { sql, one, type Tx } from '../../db/index.ts'
import { check, type Actor } from '../../shared/index.ts'
import { record } from '../audit/index.ts'
export const token = () => randomBytes(32).toString('base64url')
export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export function seal(secret: string, value: string) {
  const iv = randomBytes(12),
    c = createCipheriv('aes-256-gcm', Buffer.from(hash('encryption' + secret), 'hex'), iv)
  return Buffer.concat([iv, c.update(value), c.final(), c.getAuthTag()]).toString('base64url')
}
export function open(secret: string, value: string) {
  const b = Buffer.from(value, 'base64url'),
    c = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(hash('encryption' + secret), 'hex'),
      b.subarray(0, 12),
    )
  c.setAuthTag(b.subarray(-16))
  return Buffer.concat([c.update(b.subarray(12, -16)), c.final()]).toString()
}
export type Permission = 'clinical' | 'staff' | 'billing' | 'admin' | 'calendar'
export function requirePermission(a: Actor, p: Permission) {
  check(
    a.role === 'clinic_admin' ||
      p === 'staff' ||
      p === 'calendar' ||
      (p === 'clinical' && a.role === 'doctor') ||
      (p === 'billing' && a.role === 'receptionist'),
    'FORBIDDEN',
    403,
  )
}
export async function authenticate(key: string, header?: string) {
  try {
    const { payload } = await jwtVerify<Actor>(
      header?.replace(/^Bearer /, '') ?? '',
      Buffer.from(key),
      { algorithms: ['HS256'], audience: 'staff' },
    )
    return payload
  } catch {
    check(false, 'UNAUTHORIZED', 401)
  }
}
export async function member(tx: Tx, uid: string) {
  const actor = await one<Actor & { mfa_due: boolean; support: boolean }>(
    tx,
    sql`select false support,m.user_id,m.clinic_id,m.role,coalesce(not u.mfa_enabled and m.role!='receptionist' and u.first_login<now()-interval '7 days',false) mfa_due from memberships m join users u on u.id=m.user_id join clinics c on c.id=m.clinic_id where user_id=${uid} and m.active and u.status='active' and c.status='active' and not u.platform_admin`,
  )
  if (actor?.support) await record(tx, actor, 'support.access', uid)
  return actor
}
async function issue(tx: Tx, key: string, a: Actor, family: string = randomUUID()) {
  const refresh = token()
  await sql`insert into refresh_tokens(user_id,tenant,token_hash,family_id,expires_at) values(${a.user_id},${a.clinic_id},${hash(refresh)},${family},now()+interval '30 days')`.execute(
    tx,
  )
  const access = await new SignJWT({ user_id: a.user_id, role: a.role, clinic_id: a.clinic_id })
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience('staff')
    .setIssuedAt()
    .setExpirationTime('15m')
    .sign(Buffer.from(key))
  return { refresh, access }
}
export async function login(
  tx: Tx,
  key: string,
  b: { email: string; password: string; code?: string },
) {
  const u = await one<{
    id: string
    password_hash: string
    mfa_enabled: boolean
    mfa_secret_enc: string
    recovery: string[]
    last_totp: string | null
    locked: boolean
  }>(
    tx,
    sql`select *,locked_until>now() locked from users where email=${b.email} and status='active' for update`,
  )
  if (!u || u.locked) return null
  const a = await member(tx, u.id)
  const valid = await argon.verify(u.password_hash, b.password)
  const recovery = hash(b.code ?? '')
  const step = Math.floor(Date.now() / 30000)
  if (
    !valid ||
    !a ||
    (u.mfa_enabled &&
      !(
        b.code &&
        (u.recovery.includes(recovery) ||
          (/^\d{6}$/.test(b.code) &&
            Number(u.last_totp) < step &&
            (await verify({ secret: open(key, u.mfa_secret_enc), token: b.code })).valid))
      ))
  ) {
    await sql`update users set failures=failures+1,locked_until=case when failures>=4 then now()+interval '10 minutes' end where id=${u.id}`.execute(
      tx,
    )
    return null
  }
  await sql`update users set first_login=coalesce(first_login,now()),failures=0,last_totp=${u.mfa_enabled && !u.recovery.includes(recovery) ? step : u.last_totp},recovery=array_remove(recovery,${recovery}) where id=${u.id}`.execute(
    tx,
  )
  await record(tx, a, 'login', u.id)
  return issue(tx, key, a)
}
export async function rotate(tx: Tx, key: string, t: string, logout: boolean) {
  const r = await one<{ user_id: string; family_id: string; revoked_at: Date; expired: boolean }>(
    tx,
    sql`select *,expires_at<=now() expired from refresh_tokens where token_hash=${hash(t)} and tenant=app_clinic_id() for update`,
  )
  if (!r) return null
  if (logout || r.revoked_at || r.expired) {
    await sql`update refresh_tokens set revoked_at=now() where family_id=${r.family_id}`.execute(tx)
    return null
  }
  await sql`update refresh_tokens set revoked_at=now() where token_hash=${hash(t)}`.execute(tx)
  const a = await member(tx, r.user_id)
  return a ? issue(tx, key, a, r.family_id) : null
}
export async function mfa(tx: Tx, key: string, a: Actor, code?: string) {
  const u = await one<{ mfa_secret_enc: string }>(
    tx,
    sql`select mfa_secret_enc from users where id=${a.user_id} and not mfa_enabled for update`,
  )
  check(u)
  if (!code) {
    const secret = generateSecret()
    await sql`update users set mfa_secret_enc=${seal(key, secret)} where id=${a.user_id}`.execute(
      tx,
    )
    return { secret }
  }
  check(
    u.mfa_secret_enc && (await verify({ secret: open(key, u.mfa_secret_enc), token: code })).valid,
  )
  const codes = Array.from({ length: 10 }, () => token().slice(0, 16))
  await sql`update users set mfa_enabled=true,recovery=${codes.map(hash)} where id=${a.user_id}`.execute(
    tx,
  )
  await record(tx, a, 'mfa.enabled', a.user_id)
  return { codes }
}
