import { execFileSync } from 'node:child_process'
import { database } from './database.ts'
const d = await database()
try {
  execFileSync(
    process.execPath,
    [
      'node_modules/kysely-codegen/dist/cli/bin.js',
      '--dialect',
      'postgres',
      '--out-file',
      'packages/db/generated.ts',
    ],
    {
      env: { ...process.env, DATABASE_URL: d.url.replace('//app_user:', '//postgres:') },
      stdio: 'inherit',
    },
  )
} finally {
  await d.stop()
}
