import { staffSchema } from './staff-responses.ts'
import { z } from 'zod'
import { id } from '../../../packages/shared/index.ts'
const instant = z.string()
const link = z.object({ id, manageToken: z.string().optional() })
const base = '/public/clinics/:slug'
const success = z.object({ ok: z.literal(true) })
const publicSchemas: Record<string, z.ZodType> = {
  [base]: z.object({
    name: z.string(),
    otp: z.boolean(),
    anyDoctor: z.boolean(),
    indic: z.boolean(),
    logo_url: z.string().nullable(),
    locale: z.string(),
    timezone: z.string(),
    address: z.string().nullable(),
    phone: z.string().nullable(),
    doctors: z.array(
      z.object({
        id,
        display_name: z.string(),
        specialty: z.string().nullable(),
        photo_url: z.string().nullable(),
        bio: z.string().nullable(),
      }),
    ),
    hours: z.array(
      z.object({
        doctor_id: id,
        weekday: z.number(),
        start_time: z.string(),
        end_time: z.string(),
      }),
    ),
    services: z.array(
      z.object({
        id,
        name_ar: z.string(),
        name_en: z.string(),
        duration_minutes: z.number(),
        price_cents: z.number(),
        doctor_ids: z.array(id),
      }),
    ),
  }),
  [base + '/otp']: success,
  [base + '/holds']: z.object({ holdId: id, holdSecret: z.string(), expiresAt: instant }),
  [base + '/appointments']: link,
  [base + '/waitlist']: z.object({ id }),
  '/public/appointments/:token': z.object({
    slug: z.string(),
    clinic: z.string(),
    doctor: z.string(),
    timezone: z.string(),
    id,
    doctor_id: id,
    service_id: id,
    status: z.string(),
    starts_at: instant,
    ends_at: instant,
  }),
  '/public/appointments/:token/cancel': success,
  '/public/appointments/:token/reschedule': link,
  '/public/waitlist-offers/:token': z.object({
    doctorId: id,
    serviceId: id,
    startsAt: z.string(),
    slug: z.string(),
    clinic: z.string(),
    doctor: z.string(),
    timezone: z.string(),
    expiresAt: z.string(),
  }),
  '/public/waitlist-offers/:token/accept': link,
}
export function responses(path: string, method: string) {
  const output = path.endsWith('/availability')
    ? z.array(z.object({ startsAt: z.string(), endsAt: z.string() }))
    : (publicSchemas[path] ?? staffSchema(path, method))
  return output ? { response: { 200: output } } : {}
}
