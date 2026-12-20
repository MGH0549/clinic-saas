import { z } from 'zod'
import { id, role } from '../../../packages/shared/index.ts'
const ok = z.object({ ok: z.literal(true) })
const ref = z.object({ id })
const url = z.object({ url: z.string() })
function row(fields: string) {
  return z.object({
    id,
    ...Object.fromEntries(
      ('clinic_id created_at updated_at ' + fields)
        .split(' ')
        .map((key) => [key, z.unknown().optional()]),
    ),
  })
}
const doctor = row(
  'user_id display_name specialty bio photo_url slot_minutes buffer_minutes active',
)
const clinic = row('name slug timezone locale phone address logo_url settings plan status')
const service = row('name_ar name_en duration_minutes price_cents active doctor_ids')
const person = row('full_name phone_e164 phone_alt birth_date sex address notes_admin')
const duplicates = ref.extend({ possible_duplicates: z.array(row('full_name phone_e164')) })
const exception = row('doctor_id starts_at ends_at kind note')
const note = row('visit_id author_user_id body locked_at')
const visit = row(
  'patient_id doctor_id appointment_id started_at ended_at vitals diagnosis form_data',
).extend({ notes: z.array(note).optional() })
const rx = row('patient_id doctor_id visit_id issued_at notes').extend({
  items: z
    .array(row('prescription_id medication_name dose frequency duration instructions'))
    .optional(),
})
const appointment = row(
  'doctor_id service_id patient_id full_name phone_e164 reason source starts_at ends_at status',
)
const booked = ref.extend({ manageToken: z.string().optional() })
const payment = row('invoice_id appointment_id amount_cents method status received_by received_at')
const invoice = row(
  'patient_id appointment_id number status subtotal_cents discount_cents total_cents issued_at void_reason',
).extend({
  items: z.array(row('invoice_id description qty unit_price_cents')).optional(),
  payments: z.array(payment).optional(),
})
const expense = row('category amount_cents note spent_at')
const closing = row('business_date totals closed_by closed_at reopened_by reopened_at')
const ticket = row('patient_id appointment_id ticket_number business_date status counter')
const template = row('key channel language provider_template_name variables status')

const read: Record<string, z.ZodType> = {
  '/subscription': z.record(z.string(), z.unknown()),
  '/support-requests': z.array(z.record(z.string(), z.unknown())),
  '/me': z.object({ user_id: id, clinic_id: id, role, mfa_due: z.boolean(), support: z.boolean() }),
  '/clinic': clinic,
  '/doctors': doctor.array(),
  '/services': service.array(),
  '/users': row('email name role active').array(),
  '/doctors/:id/exceptions': exception.array(),
  '/audit': row('actor_user_id actor_role action entity_type entity_id meta').array(),
  '/appointments': appointment.array(),
  '/patients': person.array(),
  '/patients/:id': person,
  '/patients/:id/history': z.object({ allergies: z.string(), chronic_conditions: z.string() }),
  '/patients/:id/timeline': row('at kind').array(),
  '/visits/:id': visit,
  '/prescriptions/:id': rx,
  '/patients/:id/attachments': row('filename mime scan_status size_bytes').array(),
  '/patients/:id/attachments/:file': url,
  '/invoices': invoice.array(),
  '/invoices/:id': invoice,
  '/expenses': expense.array(),
  '/closings/:date': z.union([closing, z.object({ totals: z.unknown() })]),
  '/reports/summary': z.object({
    appointments: z.unknown(),
    sources: z.unknown(),
    no_show_rate: z.unknown(),
    revenue_cents: z.unknown(),
  }),
  '/queue/today': ticket.array(),
  '/whatsapp/status': z.object({
    state: z.string(),
    demo: z.boolean(),
    qr: z.string().optional(),
    number: z.string().optional(),
    sending: z.boolean(),
    target: z.string().optional(),
    sent: z.number(),
    failed: z.number(),
  }),
  '/message-templates': template.array(),
  '/messages/log': z.object({
    outbound: row(
      'patient_id appointment_id channel provider_message_id template_key status error_code sent_at delivered_at read_at',
    ).array(),
    inbound: row(
      'patient_id channel provider_message_id context_message_id type payload_summary received_at',
    ).array(),
  }),
  '/imports/:id': z.object({ status: z.string(), total: z.number(), processed: z.number() }),
  '/exports/:id': z.object({ status: z.string(), url: z.string().optional() }),
}
const write: Record<string, z.ZodType> = {
  '/me/mfa/enroll': z.object({ secret: z.string() }),
  '/me/mfa/confirm': z.object({ codes: z.string().array() }),
  '/clinic': clinic,
  '/doctors': doctor,
  '/doctors/:id': doctor,
  '/services': service,
  '/services/:id': service,
  '/users': ref,
  '/doctors/:id/exceptions': exception,
  '/appointments': booked,
  '/appointments/:id/reschedule': booked,
  '/patients': duplicates,
  '/patients/:id': duplicates,
  '/visits': visit,
  '/visits/:id': visit,
  '/visits/:id/notes': note,
  '/prescriptions': rx,
  '/patients/:id/attachments': ref.extend({
    url: z.string(),
    headers: z.record(z.string(), z.string()),
  }),
  '/invoices': invoice,
  '/invoices/:id/issue': invoice,
  '/invoices/:id/void': invoice,
  '/invoices/:id/payments': payment,
  '/expenses': expense,
  '/closings/:date/close': closing,
  '/queue/arrive': ticket,
  '/queue/devices': ref.extend({ token: z.string() }),
  '/message-templates': template,
  '/exports': row('kind status'),
  '/imports/patients': ref.extend({
    lines: z.array(
      z.object({
        row: z.number(),
        name: z.string(),
        phone: z.string(),
        duplicate: z.boolean().optional(),
        error: z.string().optional(),
      }),
    ),
  }),
}
export function staffSchema(path: string, method: string) {
  if (path.endsWith('.csv')) return undefined
  if (method === 'GET') return read[path]
  if (path.startsWith('/queue/:id/')) return ticket
  return write[path] ?? ok
}
