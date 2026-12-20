import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { sql, one, rows } from '../../../packages/db/index.ts'
import { check, id, label } from '../../../packages/shared/index.ts'
import { clinical, visit } from '../../../packages/core/clinical/index.ts'
import { save, record } from '../../../packages/core/audit/index.ts'
import { upload, download, confirm } from '../../../packages/core/files/index.ts'
import { preview, csv, type Line } from '../../../packages/core/imports/index.ts'
import type { Register } from './container.ts'
export function files(r: Register) {
  const path = '/patients/:id/attachments'
  r(
    'POST',
    path,
    'clinical',
    z.object({
      visit_id: id.optional(),
      filename: label,
      mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
      size_bytes: z.int().positive().max(10485760),
    }),
    async ({ tx, a, b, p, cid }) => {
      await clinical(tx, a, p.id)
      if (b.visit_id) check((await visit(tx, a, b.visit_id)).patient_id === p.id)
      const key = 'clinic/' + cid + '/patient/' + p.id + '/' + randomUUID()
      const file = await save(tx, 'attachments', {
        ...b,
        patient_id: p.id,
        storage_key: key,
        uploaded_by: a.user_id,
      })
      return {
        id: file.id,
        url: await upload(key, b.mime, b.size_bytes),
        headers: { 'If-None-Match': '*', 'Content-Type': b.mime },
      }
    },
  )
  r('POST', path + '/:file/confirm', 'clinical', null, async ({ tx, a, p }) => {
    await clinical(tx, a, p.id)
    await confirm(tx, p.file, p.id)
  })
  r('GET', path, 'clinical', null, async ({ tx, a, p }) => {
    await clinical(tx, a, p.id)
    return rows(
      tx,
      sql`select id,filename,mime,scan_status,size_bytes from attachments where patient_id=${p.id} and deleted_at is null limit 100`,
    )
  })
  r('GET', path + '/:file', 'clinical', null, async ({ tx, a, p }) => {
    await clinical(tx, a, p.id)
    const f = await one<{ storage_key: string }>(
      tx,
      sql`select storage_key from attachments where patient_id=${p.id} and id=${p.file} and deleted_at is null and scan_status='clean'`,
    )
    check(f, 'NOT_FOUND', 404)
    return { url: await download(f.storage_key) }
  })
  r('POST', '/imports/patients', 'admin', null, async ({ tx, a, file }) => {
    check(file)
    const data = await file()
    let lines: Line[]
    try {
      lines = await preview(tx, data.buffer, data.xlsx)
    } catch {
      check(false, 'INVALID_SHEET')
    }
    const job = await save(tx, 'jobs', {
      kind: 'import',
      actor: a.user_id,
      status: 'preview',
      data: { lines },
    })
    return { id: job.id, lines }
  })
  r('GET', '/imports/:id', 'admin', null, async ({ tx, p }) => {
    const job = await one(
      tx,
      sql`select status,coalesce((data->>'total')::int,jsonb_array_length(data->'lines')) total,coalesce((data->>'offset')::int,0) processed from jobs where id=${p.id} and kind='import'`,
    )
    check(job, 'NOT_FOUND', 404)
    return job
  })
  r('POST', '/imports/:id/commit', 'admin', null, async ({ tx, p }) => {
    check(
      await one(
        tx,
        sql`update jobs set status='pending' where id=${p.id} and kind='import' and status='preview' returning id`,
      ),
      'INVALID_STATE',
      409,
    )
  })
  r('GET', '/imports/:id/errors.csv', 'admin', null, async ({ tx, p }) => {
    const job = await one<{ data: { lines: Line[] } }>(
      tx,
      sql`select data from jobs where id=${p.id} and kind='import' and status='done'`,
    )
    check(job, 'NOT_READY', 409)
    return csv(job.data.lines.map((x) => ({ row: x.row, error: x.error }))) || 'row,error'
  })
  r('POST', '/exports', 'admin', null, ({ tx, a }) =>
    save(tx, 'jobs', { kind: 'export', actor: a.user_id }),
  )
  r('GET', '/exports/:id', 'admin', null, async ({ tx, p, a }) => {
    const job = await one<{ status: string; storage_key: string; updated_at: Date }>(
      tx,
      sql`select * from jobs where kind='export' and id=${p.id}`,
    )
    check(job, 'NOT_FOUND', 404)
    if (job.status !== 'done') return { status: job.status }
    const seconds = Math.floor((+job.updated_at + 86400000 - Date.now()) / 1000)
    check(seconds > 0, 'EXPIRED', 410)
    await record(tx, a, 'export.download', p.id)
    return { status: job.status, url: await download(job.storage_key, seconds) }
  })
}
