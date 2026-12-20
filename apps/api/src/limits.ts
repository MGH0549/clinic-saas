import { check } from '../../../packages/shared/index.ts'
import { phone } from '../../../packages/core/patients/index.ts'
import { hash } from '../../../packages/core/identity/index.ts'
export function limiter() {
  const buckets = new Map<string, { count: number; until: number }>()
  return (key: string, max: number) => {
    const digest = hash(key)
    if (buckets.size > 5000)
      for (const [k, v] of buckets) if (v.until < Date.now()) buckets.delete(k)
    check(buckets.size < 100000, 'RATE_LIMIT', 429)
    let entry = buckets.get(digest)
    if (!entry || entry.until <= Date.now()) {
      entry = { count: 0, until: Date.now() + 60000 }
      buckets.set(digest, entry)
    }
    check(++entry.count <= max, 'RATE_LIMIT', 429)
  }
}
export async function bookingChecks(
  body: unknown,
  cid: string,
  limit: ReturnType<typeof limiter>,
  challenge: unknown,
) {
  const data = body as { patient?: { phone: string } }
  if (data?.patient) limit(cid + phone(data.patient.phone), 5)
  const secret = process.env.TURNSTILE_SECRET
  if (secret) {
    check(typeof challenge === 'string', 'BOT_CHECK', 403)
    const result = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret, response: challenge }),
      signal: AbortSignal.timeout(4000),
    })
    check(result.ok && ((await result.json()) as { success: boolean }).success, 'BOT_CHECK', 403)
  }
}
