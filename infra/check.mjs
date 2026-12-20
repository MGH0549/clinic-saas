import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { build } from './apps/api/src/container.ts'
import { config } from './packages/shared/index.ts'
import { provision } from './packages/core/clinics/index.ts'
import { connect, one, sql } from './packages/db/index.ts'
Object.assign(process.env, {
  CLINIC_NAME: 'Smoke',
  CLINIC_SLUG: 'smoke',
  ADMIN_EMAIL: 'admin@example.test',
  ADMIN_PASSWORD: randomUUID(),
})
await provision()
const env = config.parse(process.env),
  db = connect(env.DATABASE_URL)
const { id: clinicId } = await one(db, sql`select public_clinic('smoke') id`)
await db.destroy()
const second = await build(env)
const other = await second.listen({ host: '127.0.0.1', port: 0 })
const base = 'http://127.0.0.1:3000'
let auth = ''
async function post(path, body) {
  const response = await fetch(base + '/v1' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: auth },
    body: JSON.stringify(body),
  })
  assert.equal(response.status, 200, path)
  return response.json()
}
const login = await post('/auth/login', {
  clinicId,
  email: process.env.ADMIN_EMAIL,
  password: process.env.ADMIN_PASSWORD,
})
auth = 'Bearer ' + login.accessToken
const patient = await post('/patients', { full_name: 'Test Name', phone_e164: '01012345678' })
const device = await post('/queue/devices', {})
const ticket = await post('/queue/arrive', { patientId: patient.id })
const abort = new AbortController()
const t = setTimeout(() => abort.abort(), 10000)
try {
  const readers = await Promise.all(
    [base, other].map(async (origin) => {
      const res = await fetch(origin + '/v1/public/clinics/smoke/tv-stream?token=' + device.token, {
        signal: abort.signal,
      })
      assert.equal(res.status, 200)
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      const first = await reader.read()
      assert.ok(first.value.includes('data: []'))
      return reader
    }),
  )
  await new Promise((resolve) => setTimeout(resolve, 500))
  await post('/queue/' + ticket.id + '/call', { counter: 'A' })
  for (const reader of readers) {
    let buffer = ''
    while (!buffer.includes('ticket_number')) {
      const chunk = await reader.read()
      assert.ok(!chunk.done)
      buffer += chunk.value
    }
    assert.ok(!buffer.includes('Test Name') && !buffer.includes(patient.id))
    assert.deepEqual(JSON.parse(buffer.split('data: ').at(-1)), [
      { ticket_number: 1, counter: 'A' },
    ])
  }
  console.log('Both API instances delivered a TV-safe event via Redis')
} finally {
  clearTimeout(t)
  abort.abort()
  await second.close()
}
const form = new FormData()
form.set(
  'file',
  new Blob(['name,phone\n' + 'Example,01212345678\n'.repeat(4999) + 'bad,INVALID'], {
    type: 'text/csv',
  }),
  'example.csv',
)
const upload = await fetch(base + '/v1/imports/patients', {
  method: 'POST',
  body: form,
  headers: { authorization: auth },
})
assert.equal(upload.status, 200)
const preview = await upload.json()
assert.equal(preview.lines.length, 5000)
await post('/imports/' + preview.id + '/commit', {})
let report = ''
for (let n = 0; n < 45; n++) {
  await new Promise((resolve) => setTimeout(resolve, 1000))
  const result = await fetch(base + '/v1/imports/' + preview.id + '/errors.csv', {
    headers: { authorization: auth },
  })
  if (result.ok) {
    report = await result.text()
    break
  }
  assert.equal(result.status, 409)
}
assert.equal(report.trim(), 'row,error\r\n"5001","INVALID_PHONE"')
const client = connect(env.DATABASE_URL)
const { withClinic } = await import('./packages/db/index.ts')
const imported = await withClinic(client, clinicId, (tx) =>
  one(tx, sql`select count(*)::int n from patients where full_name='Example'`),
)
assert.equal(imported.n, 4999)
await client.destroy()
console.log('Imported 4999 valid patients through BullMQ and downloaded one error')
import { CreateBucketCommand } from '@aws-sdk/client-s3'
import { store } from './packages/core/files/index.ts'
import { unzipSync, strFromU8 } from 'fflate'
import { createServer } from 'node:net'
const storage = store()
await storage.send(new CreateBucketCommand({ Bucket: 'clinic' }))
const scan = createServer((socket) => {
  let buffer = Buffer.alloc(0)
  socket.on('data', (data) => {
    buffer = Buffer.concat([buffer, data])
    if (buffer.length >= 14 && buffer.subarray(-4).every((n) => n === 0)) {
      assert.ok(buffer.toString().startsWith('zINSTREAM'))
      socket.end('stream: OK\0')
    }
  })
})
await new Promise((resolve) => scan.listen(3310, '0.0.0.0', resolve))
const file = Buffer.from('%PDF-1.4\n% fixture\n%%EOF')
const path = '/patients/' + patient.id + '/attachments'
const signed = await post(path, {
  filename: 'synthetic.pdf',
  mime: 'application/pdf',
  size_bytes: file.length,
})
const put = await fetch(signed.url, { method: 'PUT', headers: signed.headers, body: file })
assert.equal(put.status, 200)
assert.ok(!(await fetch(signed.url.split('?')[0])).ok)
await post(path + '/' + signed.id + '/confirm', {})
async function poll(path) {
  for (let i = 0; i < 35; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const res = await fetch(base + '/v1' + path, { headers: { authorization: auth } })
    if (res.ok) {
      const data = await res.json()
      if (data.url) return data.url
    }
  }
  throw Error('Timed out waiting for storage job')
}
const url = await poll(path + '/' + signed.id)
const download = await fetch(url)
assert.deepEqual(Buffer.from(await download.arrayBuffer()), file)
scan.close()
const job = await post('/exports', {})
const archive = await fetch(await poll('/exports/' + job.id))
const zip = unzipSync(new Uint8Array(await archive.arrayBuffer()))
assert.ok(strFromU8(zip['patients.csv']).includes('Test Name'))
assert.ok(!strFromU8(zip['appointments.csv']).includes('manage_token_hash'))
storage.destroy()
console.log('Private signed upload, simulated clamd response, download and ZIP export passed')
