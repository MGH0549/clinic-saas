import {
  Component,
  ChangeDetectionStrategy,
  inject,
  signal,
  computed,
  TransferState,
  makeStateKey,
} from '@angular/core'
import { ActivatedRoute, RouterLink } from '@angular/router'
import { Title, Meta } from '@angular/platform-browser'
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms'
import {
  Screen,
  plus,
  download,
  dateKey,
  type PublicClinic,
  type Slot,
} from '../../shared-data/common'
import { Lang, State } from '../../shared-ui/ui'
type LinkInfo = {
  slug: string
  clinic: string
  doctor: string
  timezone: string
  doctor_id: string
  service_id: string
  starts_at: string
  status: string
  expiresAt: string
  startsAt: string
}
type Hold = { holdId: string; holdSecret: string; expiresAt: string }
type Result = { id: string; manageToken?: string }
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, Lang, State, ReactiveFormsModule],
  templateUrl: './booking.html',
})
export class Booking extends Screen {
  private static profiles = new Map<string, { until: number; profile: PublicClinic }>()
  async profile() {
    if (this.client) return this.get<PublicClinic>(this.path)
    const key = this.cfg.apiBase + this.path,
      cache = Booking.profiles
    const hit = cache.get(key)
    if (hit && hit.until > Date.now()) return hit.profile
    const profile = await this.get<PublicClinic>(this.path)
    if (cache.size >= 100) cache.delete(cache.keys().next().value!)
    cache.set(key, { until: Date.now() + 30000, profile })
    return profile
  }
  route = inject(ActivatedRoute).snapshot
  meta = inject(Meta)
  title = inject(Title)
  transfer = inject(TransferState)
  slug = this.route.params['slug'] as string
  token = this.route.params['token'] as string
  offer = ['o', 'waitlist-offers'].includes(this.route.url[0]?.path)
  clinic = signal<PublicClinic | null>(null)
  info = signal<LinkInfo | null>(null)
  step = signal(this.token ? 7 : this.route.url.length === 2 ? 1 : 0)
  service = signal('')
  doctor = signal('')
  selected = signal<Slot | null>(null)
  list = signal<Slot[]>([])
  start = signal('')
  day = signal('')
  hold = signal<Hold | null>(null)
  seconds = signal(0)
  link = signal('')
  consent = signal(true)
  privacy = signal(false)
  key = ''
  waiting = signal(false)
  otpSent = signal(false)
  days = computed(() =>
    this.start() ? Array.from({ length: 14 }, (_, i) => plus(this.start(), i)) : [],
  )
  svc = computed(() => this.clinic()?.services.find((x) => x.id === this.service()))
  docs = computed(
    () => this.clinic()?.doctors.filter((x) => this.svc()?.doctor_ids.includes(x.id)) || [],
  )
  doc = computed(() =>
    this.docs().find((x) => x.id === (this.selected()?.doctorId || this.doctor())),
  )
  slots = computed(() => this.list().filter((s) => this.local(s) === this.day()))
  form = inject(FormBuilder).nonNullable.group({
    name: ['', [Validators.required, Validators.minLength(2), Validators.maxLength(200)]],
    phone: ['', [Validators.required, Validators.pattern(/^(?:\+20|0)1[0125]\d{8}$/)]],
    reason: ['', Validators.maxLength(200)],
    code: [''],
    website: [''],
  })
  get path() {
    return '/public/clinics/' + encodeURIComponent(this.slug)
  }
  get manage() {
    return (
      '/public/' +
      (this.offer ? 'waitlist-offers' : 'appointments') +
      '/' +
      encodeURIComponent(this.token)
    )
  }
  local = (s: Slot) => dateKey(s.startsAt, this.l.zone())
  has = (d: string) => this.list().some((s) => this.local(s) === d)
  label = (s: PublicClinic['services'][number]) => (this.l.lang() === 'ar' ? s.name_ar : s.name_en)
  get timer() {
    return Math.floor(this.seconds() / 60) + ':' + String(this.seconds() % 60).padStart(2, '0')
  }
  get editable() {
    const i = this.info()
    return i && ['booked', 'confirmed'].includes(i.status) && Date.parse(i.starts_at) > Date.now()
  }
  ngOnInit() {
    if (this.token && !this.client) return
    this.init()
    if (this.client) {
      const id = setInterval(() => this.tick(), 1000)
      this.ref.onDestroy(() => clearInterval(id))
    }
  }
  init() {
    this.run(async () => {
      if (this.token) {
        const info = await this.get<LinkInfo>(this.manage)
        this.info.set(info)
        this.slug = info.slug
        this.l.zone.set(info.timezone)
        this.tick()
        if (this.offer) return
        this.service.set(info.service_id)
        this.doctor.set(info.doctor_id)
      }
      if (!this.slug) throw Error('NOT_FOUND')
      const k = makeStateKey<PublicClinic | null>('clinic-' + this.slug),
        clinic = this.transfer.get(k, null) ?? (await this.profile())
      if (!this.client) this.transfer.set(k, clinic)
      this.clinic.set(clinic)
      this.l.zone.set(clinic.timezone)
      this.l.indic.set(clinic.indic)
      if (!this.l.preference) this.l.set(clinic.locale, false)
      this.title.setTitle(clinic.name)
      for (const [name, content] of Object.entries({
        'og:title': clinic.name,
        'og:description': clinic.address || this.t('bookNow'),
        'og:image': clinic.logo_url?.startsWith('data:')
          ? this.cfg.publicBase + '/' + this.slug + '/logo.webp'
          : clinic.logo_url || this.cfg.publicBase + '/assets/clinic.svg',
        'twitter:title': clinic.name,
        'twitter:card': 'summary',
        description: clinic.address || this.t('bookNow'),
      }))
        this.meta.updateTag(
          name.startsWith('og:') ? { property: name, content } : { name, content },
        )
      this.l.doc
        .querySelector('link[rel=manifest]')
        ?.setAttribute('href', '/' + encodeURIComponent(this.slug) + '/manifest.webmanifest')
      if (this.step() === 1 && clinic.services.length === 1)
        this.chooseService(clinic.services[0].id)
    })
  }
  hours = computed(() => {
    const map = new Map<string, string[]>()
    for (const x of this.clinic()?.hours || []) {
      const k = x.start_time.slice(0, 5) + ' – ' + x.end_time.slice(0, 5)
      const v = map.get(k) ?? []
      const d = this.l.fmt(plus('2026-01-04', x.weekday), { weekday: 'short' })
      if (!v.includes(d)) v.push(d)
      map.set(k, v)
    }
    return Array.from(map.entries())
  })
  chooseService(id: string) {
    this.service.set(id)
    this.step.set(2)
  }
  pick(id: string) {
    this.doctor.set(id)
    this.start.set(this.l.today())
    this.step.set(3)
    this.run(() => this.availability())
  }
  async availability() {
    const doctors = this.doctor() ? [this.doctor()] : this.docs().map((d) => d.id)
    const batches = await Promise.all(
      doctors.map(async (doctorId) =>
        (
          await this.get<Slot[]>(
            this.path +
              '/availability?doctorId=' +
              doctorId +
              '&serviceId=' +
              this.service() +
              '&from=' +
              this.start() +
              '&to=' +
              plus(this.start(), 13),
          )
        ).map((s) => ({ ...s, doctorId })),
      ),
    )
    const all = batches.flat().sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    this.list.set([...new Map(all.map((s) => [s.startsAt, s])).values()])
    if (!this.has(this.day())) this.day.set(all.length ? this.local(all[0]) : this.start())
  }
  shift(n: number) {
    this.start.set(plus(this.start(), n))
    this.run(() => this.availability())
  }
  async resetSlots() {
    this.step.set(3)
    this.hold.set(null)
    this.selected.set(null)
    await this.availability()
  }
  take(s: Slot) {
    if (this.hold()) return
    if (this.token) {
      this.selected.set(s)
      return
    }
    this.run(async () => {
      try {
        const h = await this.api.post<Hold>(this.path + '/holds', {
          ...this.pair(s),
          startsAt: s.startsAt,
          website: '',
        })
        this.hold.set(h)
        this.selected.set(s)
        this.tick()
        this.key = crypto.randomUUID()
        this.otpSent.set(false)
      } catch (e) {
        await this.resetSlots()
        throw e
      }
    })
  }
  pair(s?: Slot) {
    return {
      doctorId: s?.doctorId || this.doctor() || this.docs()[0]?.id,
      serviceId: this.service(),
    }
  }
  tick() {
    const until =
      this.hold()?.expiresAt || (this.offer && this.step() === 7 ? this.info()?.expiresAt : '')
    if (!until) return
    const n = Math.max(0, Math.ceil((Date.parse(until) - Date.now()) / 1000))
    this.seconds.set(n)
    if (!n && this.hold() && !this.busy()) {
      this.run(async () => {
        await this.resetSlots()
        throw Error('HOLD_INVALID')
      })
    }
  }
  goBack() {
    const n = this.step()
    if (n === 3) {
      this.hold.set(null)
      this.selected.set(null)
      this.list.set([])
    }
    if (n === 3 && this.token) {
      this.step.set(7)
      return
    }
    if (n === 4 && this.waiting()) {
      this.waiting.set(false)
      this.step.set(3)
      return
    }
    if (n === 2 && this.clinic()?.services.length === 1) this.step.set(0)
    else this.step.set(n - 1)
  }
  details() {
    const { name, phone } = this.form.getRawValue()
    if (!this.form.valid || !name.trim()) {
      this.form.markAllAsTouched()
      return
    }
    if (this.waiting()) {
      this.run(async () => {
        await this.api.post(this.path + '/waitlist', {
          ...this.pair(),
          patient: { name, phone },
          earliest: new Date().toISOString(),
          latest: new Date(Date.now() + 14 * 86400000).toISOString(),
        })
        this.step.set(8)
      })
      return
    }
    if (this.clinic()?.otp && !this.otpSent()) {
      this.run(async () => {
        await this.api.post(this.path + '/otp', { ...this.hold(), patient: { phone } })
        this.otpSent.set(true)
      })
      return
    }
    this.step.set(5)
  }
  submit() {
    this.run(async () => {
      const { name, phone, reason, website, code } = this.form.getRawValue()
      let r: Result
      try {
        r = this.token
          ? await this.api.post<Result>(
              this.manage + (this.offer ? '/accept' : '/reschedule'),
              this.offer ? undefined : { startsAt: this.selected()?.startsAt },
            )
          : await this.api.post<Result>(
              this.path + '/appointments',
              {
                ...this.hold(),
                patient: { name: name.trim(), phone },
                reason: reason || undefined,
                code: code || undefined,
                website,
                reminders: this.consent(),
              },
              this.key,
            )
      } catch (e) {
        if (e instanceof Error && ['SLOT_TAKEN', 'HOLD_INVALID'].includes(e.message) && !this.offer)
          await this.resetSlots()
        throw e
      }
      this.hold.set(null)
      if (r.manageToken) this.link.set('/a/' + r.manageToken)
      this.step.set(6)
    })
  }
  cancel() {
    if (confirm(this.t('sure')))
      this.run(async () => {
        await this.api.post(this.manage + '/cancel')
        this.info.update((i) => i && { ...i, status: 'cancelled' })
      })
  }
  ics() {
    const start = this.selected()?.startsAt || this.info()?.startsAt || this.info()?.starts_at
    if (!start) return
    const fmt = (v: number) => new Date(v).toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z'
    download(
      new Blob(
        [
          [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//Clinic//Appointments//EN',
            'BEGIN:VEVENT',
            'UID:' + crypto.randomUUID(),
            'DTSTAMP:' + fmt(Date.now()),
            'DTSTART:' + fmt(Date.parse(start)),
            'DTEND:' +
              fmt(Date.parse(this.selected()?.endsAt || '') || Date.parse(start) + 1800000),
            'SUMMARY:' + this.t('clinic'),
            'END:VEVENT',
            'END:VCALENDAR',
          ].join('\r\n'),
        ],
        { type: 'text/calendar' },
      ),
      'clinic.ics',
    )
  }
}
