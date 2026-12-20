import { Component, ChangeDetectionStrategy, computed, signal, inject } from '@angular/core'
import { FormBuilder, ReactiveFormsModule } from '@angular/forms'
import { RouterLink } from '@angular/router'
import { DateTime } from 'luxon'
import { State } from '../../shared-ui/ui'
import {
  Staff,
  type Doctor,
  type Service,
  type Appointment,
  type Patient,
} from '../../shared-data/staff'
import { dateKey, plus, type Slot } from '../../shared-data/common'
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [State, ReactiveFormsModule, RouterLink],
  templateUrl: './calendar.html',
  styleUrl: './calendar.css',
})
export class Calendar extends Staff {
  list = this.route.snapshot.url[0].path === 'appointments'
  day = signal(this.today)
  week = signal(false)
  doctor = signal('')
  status = signal('')
  term = signal('')
  now = signal(Date.now())
  docs = signal<Doctor[]>([])
  services = signal<Service[]>([])
  all = signal<Appointment[]>([])
  selected = signal<Appointment | null>(null)
  panel = signal('')
  slots = signal<Slot[]>([])
  matches = signal<Patient[]>([])
  existing = signal<Patient | null>(null)
  fresh = signal(false)
  searchTimer = 0
  generation = 0
  slotVersion = 0
  key = ''
  states: Record<string, string[]> = {
    booked: ['confirmed', 'arrived', 'no_show', 'cancelled'],
    confirmed: ['arrived', 'no_show', 'cancelled'],
    arrived: ['in_visit', 'cancelled'],
    in_visit: ['completed'],
  }
  form = inject(FormBuilder).nonNullable.group({
    date: this.today,
    doctor: '',
    service: '',
    time: '',
    source: 'phone',
    name: '',
    phone: '',
    reason: '',
  })
  dates = computed(() => {
    const d = this.day(),
      offset = (new Date(d).getUTCDay() + (this.l.lang() === 'ar' ? 1 : 0)) % 7
    return this.week() ? Array.from({ length: 7 }, (_, i) => plus(d, i - offset)) : [d]
  })
  results = computed(() =>
    this.all().filter(
      (a) =>
        (!this.doctor() || this.doctor() === a.doctor_id) &&
        (!this.status() || a.status === this.status()) &&
        (!this.term() ||
          [a.full_name, a.phone_e164].join(' ').toLowerCase().includes(this.term().toLowerCase())),
    ),
  )
  columns = computed(() =>
    this.dates().flatMap((d) =>
      this.docs()
        .filter((doc) => doc.active && (!this.doctor() || doc.id === this.doctor()))
        .map((doc) => ({
          d,
          doc,
          items: this.results().filter(
            (a) => a.doctor_id === doc.id && dateKey(a.starts_at, this.l.zone()) === d,
          ),
        })),
    ),
  )
  hours = computed(() => {
    const values = this.results().map((a) => this.minutes(a.starts_at) / 60)
    const start = Math.floor(Math.min(9, ...values))
    const end = Math.ceil(Math.max(21, ...values.map((x) => x + 1)))
    return Array.from({ length: end - start }, (_, i) => start + i)
  })
  minutes = (v: string | number) => {
    const dt = DateTime.fromMillis(typeof v === 'string' ? Date.parse(v) : v, {
      zone: this.l.zone(),
    })
    return dt.hour * 60 + dt.minute
  }
  top = (v: string | number) => (this.minutes(v) - this.hours()[0] * 60) * 1.3
  height = (a: Appointment) =>
    Math.max(22, ((Date.parse(a.ends_at) - Date.parse(a.starts_at)) / 60000) * 1.3 - 2)
  hour = (h: number) =>
    this.l.fmt(DateTime.fromISO(this.day(), { zone: this.l.zone() }).set({ hour: h }).toJSDate(), {
      hour: 'numeric',
      hour12: true,
    })
  doc = (id: string) => this.docs().find((x) => x.id === id)?.display_name
  svc = (id: string) => this.serviceName(this.services().find((x) => x.id === id))
  ngOnInit() {
    const cached = this.auth.schedule
    if (cached?.date === this.today) {
      this.docs.set(cached.doctors)
      this.services.set(cached.services)
      this.all.set(cached.items)
    }
    this.run(async () => {
      const [docs, services] = await Promise.all([this.dir.doctors(), this.dir.services()])
      this.docs.set(docs)
      this.services.set(services)
      await this.load()
      const patient = this.route.snapshot.queryParamMap.get('patient')
      if (patient) {
        this.open()
        this.selectPatient(await this.get<Patient>('/patients/' + patient))
      }
    })
    const timer = setInterval(() => {
      this.now.set(Date.now())
      if (this.net.online() && !this.busy()) this.load().catch((e) => this.fail(e))
    }, 30000)
    this.ref.onDestroy(() => {
      clearInterval(timer)
      clearTimeout(this.searchTimer)
    })
  }
  async load() {
    const version = ++this.generation
    const list = await Promise.all(
      this.dates().map(async (date) => {
        const data: Appointment[] = []
        let batch: Appointment[]
        do {
          batch = await this.get<Appointment[]>(
            '/appointments?limit=100&date=' +
              date +
              (data.length ? '&cursor=' + data.at(-1)!.id : ''),
          )
          data.push(...batch)
        } while (batch.length === 100)
        return data
      }),
    )
    if (version !== this.generation || this.ref.destroyed || !this.me()) return
    const today = this.dates().indexOf(this.today)
    if (today >= 0)
      this.auth.schedule = {
        date: this.today,
        doctors: this.docs(),
        services: this.services(),
        items: list[today].filter((a) => a.status !== 'expired'),
      }
    this.all.set(
      list
        .flat()
        .filter((a) => a.status !== 'expired')
        .sort((a, b) => a.starts_at.localeCompare(b.starts_at)),
    )
    if (this.panel() !== 'new') {
      const current =
        this.results().find((a) => a.id === this.selected()?.id) ||
        this.results().find((a) => a.status === 'in_visit') ||
        this.results()[0]
      this.selected.set(current || null)
      if (this.panel() !== 'move') this.panel.set(current && innerWidth >= 880 ? 'detail' : '')
    }
  }
  refresh() {
    this.run(() => this.load())
  }
  change(n: number) {
    this.day.set(n ? plus(this.day(), n * (this.week() ? 7 : 1)) : this.today)
    this.refresh()
  }
  toggle(week: boolean) {
    this.week.set(week)
    this.doctor.set(week ? this.doctor() || this.docs()[0]?.id || '' : '')
    this.refresh()
  }
  choose(a: Appointment) {
    this.selected.set(a)
    this.panel.set('detail')
  }
  open(doc?: Doctor, date = this.day(), at?: number, move = false) {
    if (!this.net.online()) return
    const a = move ? this.selected() : null,
      id = a?.doctor_id || doc?.id || this.doctor() || this.docs().find((d) => d.active)?.id || ''
    this.key = crypto.randomUUID()
    this.panel.set(move ? 'move' : 'new')
    this.matches.set([])
    this.existing.set(null)
    this.fresh.set(false)
    this.form.reset({ date, doctor: id, service: a?.service_id || '', source: 'phone' })
    void this.times(at)
  }
  allowed() {
    return this.services().filter(
      (s) => s.active && s.doctor_ids.includes(this.form.controls.doctor.value),
    )
  }
  async times(at?: number) {
    const version = ++this.slotVersion
    const f = this.form.controls
    if (!this.allowed().some((s) => s.id === f.service.value))
      f.service.setValue(this.allowed()[0]?.id || '')
    this.slots.set([])
    f.time.setValue('')
    if (!f.service.value || !f.date.value) return
    try {
      const values = await this.get<Slot[]>(
        '/availability?doctorId=' +
          f.doctor.value +
          '&serviceId=' +
          f.service.value +
          '&from=' +
          f.date.value +
          '&to=' +
          f.date.value,
      )
      if (version === this.slotVersion) {
        this.slots.set(values)
        f.time.setValue(
          (values.find((s) => at !== undefined && this.minutes(s.startsAt) >= at) || values[0])
            ?.startsAt || '',
        )
      }
    } catch (e) {
      this.fail(e)
    }
  }
  search(text: string) {
    clearTimeout(this.searchTimer)
    this.matches.set([])
    if (text.trim().length < 2) return
    this.searchTimer = window.setTimeout(async () => {
      try {
        this.matches.set(await this.api.search<Patient[]>(text.trim(), '', 5))
      } catch (e) {
        this.fail(e)
      }
    }, 280)
  }
  selectPatient(p: Patient) {
    this.existing.set(p)
    this.matches.set([])
    this.fresh.set(false)
  }
  save() {
    this.run(async () => {
      const f = this.form.getRawValue()
      if (!f.time) throw Error('required')
      if (this.panel() === 'move')
        await this.write('/appointments/' + this.selected()?.id + '/reschedule', {
          startsAt: f.time,
        })
      else {
        if (!this.existing() && (!f.name || !f.phone)) throw Error('required')
        const result = await this.write(
          '/appointments',
          {
            doctorId: f.doctor,
            serviceId: f.service,
            startsAt: f.time,
            source: f.source,
            reason: f.reason || undefined,
            ...(this.existing()
              ? { patientId: this.existing()?.id }
              : { patient: { name: f.name, phone: f.phone } }),
          },
          'POST',
          this.key,
        )
        this.selected.set({ id: result.id } as Appointment)
      }
      this.panel.set('detail')
      this.day.set(f.date)
      await this.load()
    }, true)
  }
  remind(id: string) {
    if (this.ask())
      this.run(async () => {
        await this.write('/appointments/' + id + '/remind')
        this.notice.set('queued')
      })
  }
  transition(to: string) {
    const a = this.selected()!
    const reason = to === 'cancelled' ? prompt(this.t('why')) : null
    if (to === 'cancelled' && !reason) return
    this.run(async () => {
      if (to === 'arrived' && this.can('billing'))
        await this.write('/queue/arrive', { appointmentId: a.id })
      else
        await this.write('/appointments/' + a.id + '/transition', {
          to,
          reason: reason || undefined,
        })
      await this.load()
    }, true)
  }
}
