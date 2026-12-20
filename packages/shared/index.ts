import { z } from 'zod'
export const config = z
  .object({
    NODE_ENV: z.enum(['test', 'production', 'development']).default('development'),
    WHATSAPP_MODE: z.enum(['cloud', 'qr', 'qr_demo']).default('cloud'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z.enum(['silent', 'info', 'debug', 'warn', 'error']).default('info'),
    PLATFORM_JWT_SECRET: z.string().min(32).optional(),
    DATABASE_URL_PLATFORM: z.string().url().optional(),
    OWNER_APP_BASE_URL: z.url().optional(),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    SENTRY_DSN: z.union([z.literal(''), z.url({ protocol: /^https$/ })]).optional(),
    METRICS_TOKEN: z.union([z.literal(''), z.string().min(32)]).optional(),
    JWT_ACCESS_SECRET: z.string().min(32),
    APP_BASE_URL: z.url(),
    PUBLIC_BOOKING_BASE_URL: z.url(),
  })
  .superRefine((v, ctx) => {
    if (
      v.NODE_ENV === 'production' &&
      (!v.APP_BASE_URL.startsWith('https://') || !v.PUBLIC_BOOKING_BASE_URL.startsWith('https://'))
    )
      ctx.addIssue({ code: 'custom', message: 'HTTPS required for production origins' })
  })
export type Config = z.infer<typeof config>
export class Failure extends Error {
  code: string
  status: number
  constructor(code: string, status = 400) {
    super(code)
    this.code = code
    this.status = status
  }
}
export function check(value: unknown, code = 'INVALID_REQUEST', status = 400): asserts value {
  if (!value) throw new Failure(code, status)
}
export const id = z.uuid(),
  label = z.string().trim().min(1).max(200),
  date = z.iso.date(),
  time = z.iso.datetime({ offset: true }),
  cents = z.int().min(0).max(2147483647)
export const role = z.enum(['clinic_admin', 'doctor', 'receptionist'])
export type Actor = {
  support?: boolean
  user_id: string
  clinic_id: string
  role: z.infer<typeof role>
}
