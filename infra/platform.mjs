import { generate, generateSecret } from 'otplib'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import argon from 'argon2'
import { sql, connect } from '../packages/db/index.ts'
import { seal } from '../packages/core/identity/index.ts'
const random = () => randomBytes(32).toString('hex')
const file = '.local/owner.json'
async function admin(db, key, { role, email, password, secret }) {
  if (
    !['owner', 'sales', 'support'].includes(role) ||
    !email?.includes('@') ||
    password?.length < 14 ||
    !secret ||
    !key ||
    key.length < 32
  )
    throw Error('Invalid platform admin configuration')
  await sql`insert into platform.platform_admins(email,password_hash,mfa_secret_enc,role) values(${email},${await argon.hash(password)},${seal(key, secret)},${role}) on conflict do nothing`.execute(
    db,
  )
}
export async function seedPlatform(db, testing, cid, port) {
  const path =
    port === '55432' ? '.local/swagger-owner.json' : testing ? '.local/test-owner.json' : file
  if (!existsSync(path))
    writeFileSync(
      path,
      JSON.stringify(
        {
          db: random(),
          key: random(),
          accounts: ['owner', 'sales', 'support'].map((role) => ({
            role,
            email: role + '@example.test',
            password: random(),
            secret: generateSecret(),
          })),
        },
        null,
        2,
      ),
      { flag: 'wx', mode: 0o600 },
    )
  const data = JSON.parse(readFileSync(path, 'utf8'))
  if (!/^[0-9a-f]{64}$/.test(data.db)) throw Error('Invalid demo configuration')
  await sql.raw("alter role app_platform login password '" + data.db + "'").execute(db)
  for (const account of data.accounts) await admin(db, data.key, account)
  await db.transaction().execute(async (tx) => {
    await sql`update platform.plans set price_cents=sort_order*30000,active=true where price_cents=0 and not active and not exists(select from platform.subscriptions)`.execute(
      tx,
    )
    await sql`insert into platform.subscriptions(clinic_id,plan_id,status,price_cents_locked,current_period_end) select ${cid},id,'active',price_cents,now()+interval '1 month' from platform.plans where key='standard' on conflict do nothing`.execute(
      tx,
    )
    if (!testing)
      await sql`insert into platform.demo_requests(clinic_name,contact_name,phone_e164,specialty,doctors_range,preferred_time) select * from (values('عيادة د. منى','منى فؤاد','+201000000021','skin','2','morning'),('مركز النور','أحمد سعد','+201000000022','dental','4+','evening'),('عيادة الأمل','هالة يوسف','+201000000023','kids','1','afternoon')) seed where not exists(select from platform.demo_requests)`.execute(
        tx,
      )
  })
  return {
    DATABASE_URL_PLATFORM: 'postgres://app_platform:' + data.db + '@127.0.0.1:' + port + '/clinic',
    PLATFORM_JWT_SECRET: data.key,
    OWNER_APP_BASE_URL: 'http://localhost:4203',
  }
}
if (import.meta.main) {
  if (process.argv[2] === 'create') {
    const db = connect(process.env.DATABASE_URL_MIGRATE)
    try {
      await admin(db, process.env.PLATFORM_JWT_SECRET, {
        role: process.env.OWNER_ROLE || 'owner',
        email: process.env.OWNER_EMAIL,
        password: process.env.OWNER_PASSWORD,
        secret: process.env.OWNER_TOTP_SECRET,
      })
    } finally {
      await db.destroy()
    }
  } else {
    const a = JSON.parse(
      readFileSync(process.argv.includes('--swagger') ? '.local/swagger-owner.json' : file, 'utf8'),
    ).accounts.find(
      (a) => a.role === (process.argv.slice(2).find((x) => x !== '--swagger') || 'owner'),
    )
    console.log(
      'Local demo only\nEmail',
      a.email,
      '\nPassword',
      a.password,
      '\nMFA',
      await generate({ secret: a.secret }),
      '\nSeconds remaining',
      30 - (Math.floor(Date.now() / 1000) % 30),
    )
  }
}
