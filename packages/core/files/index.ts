import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { createConnection } from 'node:net'
import { check } from '../../shared/index.ts'
import { one, sql, type Tx } from '../../db/index.ts'
import { save } from '../audit/index.ts'
export function store() {
  const e = process.env
  check(
    e.S3_ENDPOINT && e.S3_ACCESS_KEY && e.S3_SECRET_KEY && e.S3_BUCKET && e.S3_REGION,
    'STORAGE_UNAVAILABLE',
    503,
  )
  return new S3Client({
    region: e.S3_REGION,
    endpoint: e.S3_ENDPOINT,
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: e.S3_ACCESS_KEY, secretAccessKey: e.S3_SECRET_KEY },
  })
}
export const object = (Key: string) => ({ Key, Bucket: process.env.S3_BUCKET! })
export async function upload(key: string, mime: string, size: number) {
  return getSignedUrl(
    store(),
    new PutObjectCommand({
      ...object(key),
      ContentType: mime,
      ContentLength: size,
      IfNoneMatch: '*',
    }),
    {
      expiresIn: 300,
      signableHeaders: new Set(['content-type', 'content-length', 'if-none-match']),
    },
  )
}
export async function download(key: string, expiresIn = 120) {
  return getSignedUrl(
    store(),
    new GetObjectCommand({ ...object(key), ResponseContentDisposition: 'attachment' }),
    { expiresIn },
  )
}
export async function confirm(tx: Tx, id: string, patient: string) {
  const file = await one<{ storage_key: string; size_bytes: number; mime: string }>(
    tx,
    sql`select * from attachments where id=${id} and patient_id=${patient} and scan_status='pending' for update`,
  )
  check(file)
  const meta = await store().send(new HeadObjectCommand(object(file.storage_key)))
  check(meta.ContentLength === file.size_bytes && meta.ContentType === file.mime && meta.ETag)
  await save(tx, 'attachments', { scan_status: 'queued', etag: meta.ETag }, id)
}
function clam(data: Buffer) {
  return new Promise<boolean>((resolve, reject) => {
    const socket = createConnection({ host: process.env.CLAMAV_HOST ?? '127.0.0.1', port: 3310 })
    socket.setTimeout(20000, () => socket.destroy(new Error('SCAN_TIMEOUT')))
    socket.on('error', reject)
    let response = ''
    socket.on('data', (chunk) => {
      response += chunk.toString()
    })
    socket.on('end', () => {
      if (response.includes('FOUND')) resolve(false)
      else if (response.trim().replace(/\0/g, '') === 'stream: OK') resolve(true)
      else reject(new Error('SCAN_FAILED'))
    })
    socket.on('connect', () => {
      socket.write('zINSTREAM\0')
      for (let offset = 0; offset < data.length; offset += 65536) {
        const chunk = data.subarray(offset, offset + 65536),
          size = Buffer.alloc(4)
        size.writeUInt32BE(chunk.length)
        socket.write(size)
        socket.write(chunk)
      }
      socket.write(Buffer.alloc(4))
    })
  })
}
export async function scan(tx: Tx, scanner: (data: Buffer) => Promise<boolean> = clam) {
  const f = await one<{ id: string; storage_key: string; etag: string; mime: string }>(
    tx,
    sql`select * from attachments where scan_status='queued' limit 1 for update skip locked`,
  )
  if (!f) return
  const client = store(),
    src = await client.send(new GetObjectCommand({ ...object(f.storage_key), IfMatch: f.etag }))
  check(src.Body && src.ContentLength && src.ContentLength <= 10485760)
  const content = Buffer.from(await src.Body!.transformToByteArray())
  const signature: Record<string, string> = {
    'application/pdf': '25504446',
    'image/png': '89504e470d0a1a0a',
    'image/jpeg': 'ffd8ff',
    'image/webp': '52494646',
  }
  const valid =
    content.subarray(0, 8).toString('hex').startsWith(signature[f.mime]) &&
    (f.mime !== 'image/webp' || content.subarray(8, 12).toString() === 'WEBP')
  const clean = valid && (await scanner(content))
  const key = f.storage_key + '/clean'
  if (clean)
    await client.send(new PutObjectCommand({ ...object(key), Body: content, ContentType: f.mime }))
  await save(
    tx,
    'attachments',
    { scan_status: clean ? 'clean' : 'rejected', storage_key: clean ? key : f.storage_key },
    f.id,
  )
}
