import { Component, ChangeDetectionStrategy, inject, signal, computed } from '@angular/core'
import { ReactiveFormsModule, FormBuilder } from '@angular/forms'
import { RouterLink } from '@angular/router'
import { DateTime } from 'luxon'
import { Staff, type Doctor, type Service } from '../../shared-data/staff'
import { type Clinic } from '../../shared-data/auth'
import { State } from '../../shared-ui/ui'
import { plus, cents, download, type Item, type PublicClinic } from '../../shared-data/common'
import { WhatsApp } from './whatsapp'
import QRCode from 'qrcode'
type Entry = Item & {
  role: string
  email: string
  name: string
  display_name: string
  status: string
  action: string
  created_at: string
  actor_role: string
  key: string
  channel: string
  language: string
  provider_template_name: string
  template_key: string
  payload_summary: string
  patient_id: string
}
type Preview = {
  id: string
  lines: { row: number; name: string; phone: string; error?: string; duplicate?: boolean }[]
}
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, State, RouterLink, WhatsApp],
  templateUrl: './settings.html',
})
export class Settings extends Staff {
  tabs = ['profile', 'doctors', 'services', 'users', 'templates', 'tv', 'data', 'share', 'audit']
  section = signal('profile')
  rows = signal<Entry[]>([])
  inbox = signal<Entry[]>([])
  docs = signal<Doctor[]>([])
  services = signal<Service[]>([])
  selected = signal('')
  query = signal('')
  qr = signal('')
  device = signal<{ id: string; token: string } | null>(null)
  matches = computed(() =>
    this.rows().filter((r) =>
      [r.action, r.actor_role, r.name, r.display_name, r.key, r.email]
        .join(' ')
        .toLowerCase()
        .includes(this.query().toLowerCase()),
    ),
  )
  fb = inject(FormBuilder).nonNullable
  profile = this.fb.group({
    rxThermal: false,
    receiptA5: false,
    reminder_1: 24,
    reminder_2: 2,
    name: '',
    phone: '',
    address: '',
    logo_url: '',
    timezone: '',
    locale: 'ar',
    lead: 60,
    horizon: 60,
    any: false,
    indic: false,
    quiet_start: 22,
    quiet_end: 8,
  })
  doctor = this.fb.group({
    display_name: '',
    specialty: '',
    photo_url: '',
    slot_minutes: 30,
    buffer_minutes: 0,
    active: true,
    user_id: '',
  })
  user = this.fb.group({ active: true, name: '', email: '', role: 'receptionist', password: '' })
  svc = this.fb.group({
    name_ar: '',
    name_en: '',
    duration_minutes: 30,
    price: '',
    active: true,
    doctor_ids: this.fb.control<string[]>([]),
  })
  template = this.fb.group({
    key: 'appointment_confirmation',
    language: 'ar',
    channel: 'whatsapp',
    provider_template_name: '',
  })
  interval = (weekday = 6, start_time = '09:00', end_time = '17:00') =>
    this.fb.group({ weekday, start_time, end_time })
  hours = this.fb.array([this.interval()])
  exception = this.fb.group({ start: '', end: '', kind: 'off' })
  weekdays = [6, 0, 1, 2, 3, 4, 5]
  weekday = (n: number) => this.l.fmt(plus('2026-01-04', n), { weekday: 'long' })
  team = signal<Entry[]>([])
  exceptions = signal<Item[]>([])
  preview = signal<Preview | null>(null)
  processed = signal(0)
  progress = signal('')
  exporting = signal(false)
  report = signal<Blob | null>(null)
  archive = signal('')
  timers: number[] = []
  errors = computed(() => this.preview()?.lines.filter((x) => x.error).length || 0)
  duplicates = computed(() => this.preview()?.lines.filter((x) => x.duplicate).length || 0)
  get link() {
    return this.cfg.publicBase + '/' + this.clinic()?.slug
  }
  get tv() {
    return this.cfg.dashboardBase + '/tv/' + this.clinic()?.slug
  }
  ngOnInit() {
    this.route.paramMap.subscribe((p) => {
      const k =
        this.route.snapshot.url[0].path === 'messages' ? 'messages' : p.get('section') || 'profile'
      this.section.set(k)
      this.rows.set([])
      this.query.set('')
      this.selected.set('')
      this.run(() => this.load())
    })
    this.ref.onDestroy(() => this.timers.forEach(clearTimeout))
  }
  async load() {
    const k = this.section()
    if (k === 'profile') {
      const c = this.clinic()!,
        s = c.settings
      this.profile.patchValue({
        ...c,
        rxThermal: !!s['rxThermal'],
        receiptA5: !!s['receiptA5'],
        reminder_1: Number(s['reminder_1'] ?? 24),
        reminder_2: Number(s['reminder_2'] ?? 2),
        lead: Number(s['lead_minutes'] ?? 60),
        horizon: Number(s['horizon_days'] ?? 60),
        any: !!s['any_doctor'],
        indic: !!s['indic'],
        quiet_start: Number(s['quiet_start'] ?? 22),
        quiet_end: Number(s['quiet_end'] ?? 8),
      })
      return
    }
    if (k === 'share') {
      this.qr.set(await QRCode.toDataURL(this.link, { width: 600, margin: 3 }))
      return
    }
    if (k === 'messages') {
      const log = await this.get<{ outbound: Entry[]; inbound: Entry[] }>('/messages/log')
      this.rows.set(log.outbound)
      this.inbox.set(log.inbound)
      return
    }
    if (k === 'doctors' || k === 'services') {
      this.docs.set(await this.dir.doctors())
      if (k === 'services') this.services.set(await this.dir.services())
      else
        this.team.set(
          (await this.get<Entry[]>('/users?limit=100')).filter((u) => u.role === 'doctor'),
        )
      return
    }
    if (['users', 'templates', 'audit'].includes(k))
      this.rows.set(
        await this.get<Entry[]>(k === 'templates' ? '/message-templates' : '/' + k + '?limit=100'),
      )
  }
  picture(event: Event, doctor = false) {
    const file = (event.target as HTMLInputElement).files?.[0]
    if (!file) return
    this.run(async () => {
      if (file.size > 5242880 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
        throw Error('INVALID_REQUEST')
      const image = await createImageBitmap(file)
      try {
        const canvas = document.createElement('canvas'),
          size = 192,
          scale = size / Math.max(image.width, image.height)
        canvas.width = Math.max(1, Math.round(image.width * scale))
        canvas.height = Math.max(1, Math.round(image.height * scale))
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
        const uri = canvas.toDataURL('image/webp', 0.82)
        if (uri.length > 48000 || !uri.startsWith('data:image/webp;'))
          throw Error('INVALID_REQUEST')
        const field = doctor ? this.doctor.controls.photo_url : this.profile.controls.logo_url
        field.setValue(uri)
        field.markAsDirty()
      } finally {
        image.close()
      }
    })
  }
  accountLink(recover: boolean) {
    if (!this.ask()) return
    this.run(async () => {
      const { name, email, role } = this.user.getRawValue()
      if (recover) await this.write('/users/' + this.selected() + '/recover')
      else {
        await this.write('/users/invite', { name, email, role })
        this.user.reset()
        await this.load()
      }
      this.notice.set('linkSent')
    })
  }
  save() {
    this.run(async () => {
      const k = this.section(),
        id = this.selected()
      if (k === 'profile') {
        const {
          rxThermal,
          receiptA5,
          reminder_1,
          reminder_2,
          lead,
          horizon,
          any,
          indic,
          quiet_start,
          quiet_end,
          ...fields
        } = this.profile.getRawValue()
        const c = await this.write<Clinic>(
          '/clinic',
          {
            ...fields,
            logo_url: fields.logo_url || null,
            phone: fields.phone || undefined,
            address: fields.address || undefined,
            settings: {
              rxThermal,
              receiptA5,
              reminder_1,
              reminder_2,
              lead_minutes: lead,
              horizon_days: horizon,
              any_doctor: any,
              indic,
              quiet_start,
              quiet_end,
            },
          },
          'PATCH',
        )
        this.clinic.set(c)
        this.l.zone.set(c.timezone)
        this.l.indic.set(indic)
      }
      if (k === 'templates')
        await this.write('/message-templates', this.template.getRawValue(), 'PUT')
      if (k === 'users') {
        await this.write(
          '/users' + (id ? '/' + id : ''),
          id
            ? { role: this.user.value.role, active: this.user.value.active }
            : this.user.getRawValue(),
          id ? 'PATCH' : 'POST',
        )
        this.user.reset()
        this.selected.set('')
      }
      if (k === 'services') {
        const { price, ...v } = this.svc.getRawValue()
        await this.write(
          '/services' + (id ? '/' + id : ''),
          { ...v, price_cents: cents(price) },
          id ? 'PATCH' : 'POST',
        )
        this.svc.reset()
        this.selected.set('')
      }
      if (k === 'doctors') {
        const d = this.doctor.getRawValue()
        const r = await this.write(
          '/doctors' + (id ? '/' + id : ''),
          {
            ...d,
            specialty: d.specialty || undefined,
            photo_url: d.photo_url || null,
            user_id: d.user_id || null,
          },
          id ? 'PATCH' : 'POST',
        )
        this.selected.set(r.id)
        if (!id) this.hours.clear()
      }
      await this.load()
    }, true)
  }
  editDoctor(d?: Doctor) {
    this.selected.set(d?.id || '')
    this.doctor.reset(d ? { ...d, user_id: d.user_id || '' } : {})
    this.hours.clear()
    this.exceptions.set([])
    if (d)
      this.run(async () => {
        const c = await this.get<PublicClinic>('/public/clinics/' + this.clinic()?.slug)
        for (const h of c.hours.filter((x) => x.doctor_id === d.id))
          this.hours.push(
            this.interval(h.weekday, h.start_time.slice(0, 5), h.end_time.slice(0, 5)),
          )
        this.exceptions.set(await this.get('/doctors/' + d.id + '/exceptions'))
      })
  }
  editService(s?: Service) {
    this.selected.set(s?.id || '')
    this.svc.reset(s ? { ...s, price: String(s.price_cents / 100) } : {})
  }
  allDays() {
    const h = this.hours.at(0)?.getRawValue()
    if (h && this.ask()) {
      this.hours.clear()
      this.weekdays.forEach((n) => this.hours.push(this.interval(n, h.start_time, h.end_time)))
    }
  }
  schedule() {
    if (this.ask())
      this.run(
        () =>
          this.write('/doctors/' + this.selected() + '/schedule', this.hours.getRawValue(), 'PUT'),
        true,
      )
  }
  addException() {
    this.run(async () => {
      const f = this.exception.getRawValue()
      const time = (s: string) => DateTime.fromISO(s, { zone: this.l.zone() }).toUTC().toISO()
      const r = await this.write('/doctors/' + this.selected() + '/exceptions', {
        starts_at: time(f.start),
        ends_at: time(f.end),
        kind: f.kind,
      })
      this.exceptions.update((rows) => [...rows, r])
    }, true)
  }
  pair() {
    this.run(async () => {
      this.device.set(await this.write('/queue/devices'))
    })
  }
  revoke() {
    if (this.ask())
      this.run(async () => {
        await this.write('/queue/devices/' + this.device()?.id + '/revoke')
        this.device.set(null)
      }, true)
  }
  templateKeys() {
    const s = this.clinic()?.settings
    return [
      ...new Set([
        'appointment_confirmation',
        'appointment_cancelled',
        'appointment_reminder_now',
        'waitlist_offer',
        ...[s?.['reminder_1'] ?? 24, s?.['reminder_2'] ?? 2]
          .filter(Boolean)
          .map((n) => 'appointment_reminder_' + n + 'h'),
        ...this.rows().map((r) => r.key),
      ]),
    ]
  }
  templateLabel(key: string) {
    const n = /^appointment_reminder_(\d+)h$/.exec(key)
    return n ? this.t('reminderHours') + ' ' + n[1] : this.t(key)
  }
  sample() {
    download(new Blob(['name,phone\r\n'], { type: 'text/csv' }), 'patients.csv')
  }
  upload(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0]
    if (!f) return
    this.run(async () => {
      const data = new FormData()
      data.append('file', f)
      this.processed.set(0)
      this.preview.set(await this.write('/imports/patients', data))
      this.progress.set('')
      this.report.set(null)
    })
  }
  commit() {
    if (this.ask())
      this.run(async () => {
        const id = this.preview()!.id
        await this.write('/imports/' + id + '/commit')
        this.progress.set('pending')
        this.poll(id, true)
      })
  }
  export() {
    this.run(async () => {
      const job = await this.write('/exports')
      this.exporting.set(true)
      this.poll(job.id, false)
    })
  }
  poll(id: string, importing: boolean) {
    const next = () => {
      if (this.ref.destroyed) return
      this.timers.push(
        window.setTimeout(
          async () => {
            try {
              if (importing) {
                const job = await this.get<{ status: string; processed: number }>('/imports/' + id)
                this.processed.set(job.processed)
                if (job.status === 'failed') throw Error('INVALID_SHEET')
                if (job.status !== 'done') {
                  next()
                  return
                }
                this.report.set(await this.api.blob('/imports/' + id + '/errors.csv'))
                this.progress.set('done')
              } else {
                const r = await this.get<{ status: string; url: string }>('/exports/' + id)
                if (r.status === 'done') {
                  this.archive.set(r.url)
                  this.exporting.set(false)
                } else if (r.status === 'failed') throw Error('failed')
                else next()
              }
            } catch (e) {
              if (e instanceof Error && e.message === 'NOT_READY') next()
              else {
                this.fail(e)
                this.exporting.set(false)
                this.progress.set('')
              }
            }
          },
          importing ? 2000 : 5000,
        ),
      )
    }
    next()
  }
  errorsFile() {
    if (this.report()) download(this.report()!, 'errors.csv')
  }
}
