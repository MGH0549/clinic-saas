import '@angular/compiler'
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { cents, plus, dateKey } from '../projects/shared-data/common.ts'

describe('Clinic web utilities', () => {
  it('preserves piasters when summing invoice lines', () => {
    expect(cents('0.29') * 3 + cents('14.1')).toEqual(1497)
    expect(cents(0)).toEqual(0)
    for (const value of ['-1', '0.001', '1e3', 'NaN', ''])
      expect(() => cents(value)).toThrow('INVALID_REQUEST')
  })
  it('uses Cairo dates at midnight and across summer time changes', () => {
    expect(dateKey('2026-01-01T21:30:00Z')).toBe('2026-01-01')
    expect(dateKey('2026-07-01T21:30:00Z')).toBe('2026-07-02')
    expect(plus('2028-03-01', -1)).toEqual('2028-02-29')
    expect(plus('2026-12-31', 1)).toEqual('2027-01-01')
  })
  it('provides both languages for all literal interface labels', () => {
    const [ar, en] = ['ar', 'en'].map((lang) =>
      JSON.parse(readFileSync('projects/shared-ui/assets/i18n/' + lang + '.json', 'utf8')),
    )
    expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort())
    for (const root of [
      'projects/dashboard/src',
      'projects/public-booking/src',
      'projects/shared-ui',
    ]) {
      for (const file of readdirSync(root).filter((f) => /\.(html|ts)$/.test(f))) {
        const text = readFileSync(root + '/' + file, 'utf8')
        for (const [_, key] of text.matchAll(/\bt\('([A-Za-z0-9_]+)'\)/g)) {
          expect(ar[key], file + ' ' + key).toBeTruthy()
          expect(en[key], file + ' ' + key).toBeTruthy()
        }
      }
    }
  })
})
