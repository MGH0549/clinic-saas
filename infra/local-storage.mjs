import { CreateBucketCommand, HeadBucketCommand, PutBucketCorsCommand } from '@aws-sdk/client-s3'
import { store } from '../packages/core/files/index.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises'
import { resolve } from 'node:path'

export async function initializeStorage() {
  await ensureBucket()
  await store().send(
    new PutBucketCorsCommand({
      Bucket: process.env.S3_BUCKET,
      CORSConfiguration: {
        CORSRules: [
          {
            AllowedOrigins: ['http://localhost:4200'],
            AllowedMethods: ['PUT', 'GET', 'HEAD'],
            AllowedHeaders: ['content-type', 'if-none-match'],
            MaxAgeSeconds: 300,
          },
        ],
      },
    }),
  )
}
async function ensureBucket() {
  const client = store(),
    input = { Bucket: process.env.S3_BUCKET }
  for (let i = 0; i < 30; i++) {
    try {
      await client.send(new HeadBucketCommand(input))
      return
    } catch (e) {
      if (e.$metadata?.httpStatusCode === 404) {
        await client.send(new CreateBucketCommand(input))
        return
      }
      if (i === 29) throw e
      await delay(500)
    }
  }
}
export async function defender(data) {
  const dir = await mkdtemp(resolve('.local', 'scan-')),
    file = resolve(dir, 'upload.bin')
  try {
    await writeFile(file, data, { flag: 'wx', mode: 0o600 })
    const { stdout } = await promisify(execFile)(
      resolve(process.env.ProgramFiles, 'Windows Defender', 'MpCmdRun.exe'),
      ['-Scan', '-ScanType', '3', '-File', file, '-DisableRemediation'],
      { timeout: 30000, windowsHide: true },
    )
    if (!/found no threats|no threats found/i.test(stdout)) throw Error('No clean result')
    return true
  } catch (e) {
    if (e.code === 2 && /threat.*found|found.*threat/i.test(e.stdout ?? '')) return false
    throw e
  } finally {
    await unlink(file).catch(() => {})
    await rmdir(dir).catch(() => {})
  }
}
