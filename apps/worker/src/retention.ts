import { DeleteObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3'
import { sql, rows, one, withClinic, type DB } from '../../../packages/db/index.ts'
import { object, store } from '../../../packages/core/files/index.ts'
export async function retention(db: DB) {
  const due = await rows<{ cid: string }>(db, sql`select platform.retention_due() cid`)
  for (const { cid } of due)
    await withClinic(db, cid, async (tx) => {
      if (!(await one(tx, sql`select platform.redact_due() ok`))?.ok) return
      // A failed storage operation rolls back the database change for a retry.
      const client = store(),
        prefix = 'clinic/' + cid + '/'
      try {
        let token: string | undefined
        do {
          const batch = await client.send(
            new ListObjectsV2Command({
              Bucket: process.env.S3_BUCKET!,
              Prefix: prefix,
              ContinuationToken: token,
            }),
          )
          for (const { Key } of batch.Contents || []) {
            if (!Key?.startsWith(prefix) || Key.split('/').includes('..'))
              throw Error('INVALID_STORAGE_KEY')
            await client.send(new DeleteObjectCommand(object(Key)))
          }
          token = batch.NextContinuationToken
        } while (token)
      } finally {
        client.destroy()
      }
    })
}
