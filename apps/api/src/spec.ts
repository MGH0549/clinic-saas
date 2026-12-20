import { writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { build } from './container.ts'
import { config } from '../../../packages/shared/index.ts'
const app = await build(
  config.parse({
    DATABASE_URL: 'postgres://localhost/db',
    REDIS_URL: 'redis://localhost',
    JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
    APP_BASE_URL: 'http://localhost',
    PUBLIC_BOOKING_BASE_URL: 'http://localhost',
  }),
)
await app.ready()
await writeFile('docs/openapi.json', JSON.stringify(app.swagger(), null, 2) + '\n')
await app.close()
