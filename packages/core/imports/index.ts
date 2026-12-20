import { parse } from 'csv-parse/sync'
import { readSheet } from 'read-excel-file/node'
import { zipSync, strToU8, unzipSync } from 'fflate'
import { PutObjectCommand } from '@aws-sdk/client-s3'
import { rows, sql, type Tx } from '../../db/index.ts'
import { check } from '../../shared/index.ts'
import { normalize, phone } from '../patients/index.ts'
import { object, store } from '../files/index.ts'
import { save } from '../audit/index.ts'
export type Line = { row: number; name: string; phone: string; error?: string; duplicate?: boolean }
export async function preview(tx: Tx, buffer: Buffer, xlsx: boolean) {
  if (xlsx) {
    let size = 0,
      count = 0
    unzipSync(buffer, {
      filter: (file) => {
        size += file.originalSize
        count++
        check(size <= 32 * 1024 * 1024 && count <= 300, 'INVALID_SHEET')
        return false
      },
    })
  }
  const data: unknown[][] = xlsx
    ? await readSheet(buffer)
    : parse(buffer, { bom: true, skip_empty_lines: true, relax_column_count: true })
  check(
    data.length > 1 &&
      data.length <= 10001 &&
      String(data[0][0]).toLowerCase() === 'name' &&
      String(data[0][1]).toLowerCase() === 'phone',
    'INVALID_SHEET',
  )
  const result: Line[] = data.slice(1).map(([n, p], i) => {
    const item: Line = { row: i + 2, name: String(n ?? '').trim(), phone: String(p ?? '').trim() }
    try {
      item.phone = phone(item.phone)
    } catch {
      item.error = 'INVALID_PHONE'
    }
    if (!normalize(item.name) || item.name.length > 200) item.error = 'INVALID_NAME'
    return item
  })
  const known = new Set(
    (
      await rows<{ phone_e164: string }>(
        tx,
        sql`select phone_e164 from patients where phone_e164=any(${result.map((x) => x.phone)}::text[]) and deleted_at is null`,
      )
    ).map((x) => x.phone_e164),
  )
  for (const line of result)
    if (!line.error) {
      line.duplicate = known.has(line.phone)
      known.add(line.phone)
    }
  return result
}
export function csv(data: Record<string, unknown>[]) {
  const headers = Object.keys(data[0] ?? {})
  function cell(v: unknown) {
    const s =
      v == null
        ? ''
        : v instanceof Date
          ? v.toISOString()
          : typeof v === 'object'
            ? JSON.stringify(v)
            : String(v)
    return '"' + (/^[\s]*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"'
  }
  return [headers.join(','), ...data.map((r) => headers.map((k) => cell(r[k])).join(','))].join(
    '\r\n',
  )
}
export async function runImport(tx: Tx, id: string, data: { lines: Line[]; offset?: number }) {
  const offset = data.offset ?? 0,
    batch = data.lines.slice(offset, offset + 500).filter((x) => !x.error)
  if (batch.length)
    await sql`insert into patients(full_name,name_normalized,phone_e164) values ${sql.join(batch.map((x) => sql`(${x.name},${normalize(x.name)},${x.phone})`))}`.execute(
      tx,
    )
  const done = offset + 500 >= data.lines.length
  await save(
    tx,
    'jobs',
    {
      status: done ? 'done' : 'pending',
      data: done
        ? {
            total: data.lines.length,
            offset: data.lines.length,
            lines: data.lines.filter((x) => x.error),
          }
        : { ...data, offset: offset + 500 },
    },
    id,
  )
}
export async function runExport(tx: Tx, id: string, cid: string) {
  const files: Record<string, Uint8Array> = {}
  for (const name of [
    'patients',
    'appointments',
    'visits',
    'visit_notes',
    'prescriptions',
    'prescription_items',
    'invoices',
    'invoice_items',
    'payments',
    'expenses',
  ]) {
    const data = await rows(tx, sql`select * from ${sql.table(name)}`)
    for (const row of data)
      for (const k of ['national_id_enc', 'manage_token_hash', 'hold_hash']) delete row[k]
    files[name + '.csv'] = strToU8(csv(data))
  }
  const key = 'clinic/' + cid + '/exports/' + id + '.zip'
  await store().send(
    new PutObjectCommand({ ...object(key), Body: zipSync(files), ContentType: 'application/zip' }),
  )
  await save(tx, 'jobs', { status: 'done', storage_key: key }, id)
}
