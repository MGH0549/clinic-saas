import { test, expect } from 'vitest'
import { requirePermission, seal, open, type Permission } from '../packages/core/identity/index.ts'
import { role, cents } from '../packages/shared/index.ts'
import { generate } from '../packages/core/scheduling/index.ts'
import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'
const permissions: Permission[] = ['staff', 'calendar', 'billing', 'clinical', 'admin']
for (const actor of role.options)
  for (const permission of permissions) {
    const expected =
      actor === 'clinic_admin' ||
      ['staff', 'calendar'].includes(permission) ||
      (actor === 'doctor' ? permission === 'clinical' : permission === 'billing')
    test(actor + ' ' + permission, () => {
      const fn = () =>
        requirePermission(
          { role: actor, clinic_id: randomUUID(), user_id: randomUUID() },
          permission,
        )
      if (expected) expect(fn).not.toThrow()
      else expect(fn).toThrow('FORBIDDEN')
    })
  }
test('ciphertext cannot be opened with another key', () => {
  const k = randomUUID(),
    value = randomUUID(),
    sealed = seal(k, value)
  expect(open(k, sealed)).toBe(value)
  expect(() => open(randomUUID(), sealed)).toThrow()
})
test('piasters reject fractions, negatives and overflow', () => {
  for (const bad of [1.1, -1, '100', 2147483648]) expect(cents.safeParse(bad).success).toBe(false)
})
test('extra hours and exclusions with five-minute buffers', () => {
  const day = DateTime.fromISO('2026-01-04', { zone: 'UTC' })
  const at = (minutes: number) => day.plus({ minutes }).toJSDate()
  const slots = generate(
    day,
    day.plus({ days: 1 }),
    [{ weekday: 0, start_time: '09:00', end_time: '11:00' }],
    [
      { kind: 'extra', starts_at: at(720), ends_at: at(755) },
      { kind: 'off', starts_at: at(575), ends_at: at(610) },
      { kind: 'busy', starts_at: at(640), ends_at: at(680) },
    ],
    35,
    0,
    Infinity,
  )
  expect(slots.map((s) => s.startsAt)).toEqual([at(540).toISOString(), at(720).toISOString()])
})
