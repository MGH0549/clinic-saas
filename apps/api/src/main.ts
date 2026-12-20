import { build } from './container.ts'
import { config } from '../../../packages/shared/index.ts'
if ((await import('node:fs')).existsSync('.env')) process.loadEnvFile()
const env = config.parse(process.env)
const app = await build(env)
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => app.close())
await app.listen({ port: env.PORT, host: '0.0.0.0' })
