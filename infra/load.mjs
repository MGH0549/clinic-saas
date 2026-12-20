import { setTimeout as sleep } from 'node:timers/promises'
const endpoint = new URL(process.env.TEST_AVAILABILITY_URL)
if (
  !['localhost', '127.0.0.1'].includes(endpoint.hostname) ||
  !endpoint.pathname.endsWith('/availability')
)
  throw Error('Use a local availability URL')
const start = performance.now()
const times = await Promise.all(
  Array.from({ length: 3000 }, async (_, i) => {
    await sleep(Math.max(0, start + i * 10 - performance.now()))
    const before = performance.now()
    const r = await fetch(endpoint)
    await r.arrayBuffer()
    return r.ok ? performance.now() - before : Infinity
  }),
)
times.sort((a, b) => a - b)
const p95 = times[Math.floor(times.length * 0.95)]
const errors = times.filter((x) => !Number.isFinite(x)).length
console.log({ requests: times.length, errors, p95, seconds: (performance.now() - start) / 1000 })
if (errors || p95 >= 300) process.exitCode = 1
