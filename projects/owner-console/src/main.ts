import { Component, signal, ChangeDetectorRef, inject } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { bootstrapApplication } from '@angular/platform-browser'
import { provideHttpClient } from '@angular/common/http'
import { setup, Screen, config, cents } from '../../shared-data/common'
import { Lang, Brand } from '../../shared-ui/ui'
interface Row {
  id: string
  name: string
  email: string
  role: string
  clinic_name: string
  contact_name: string
  phone_e164: string
  specialty: string
  doctors_range: string
  preferred_time: string
  status: string
  notes: string
  demo_at: string
  name_ar: string
  name_en: string
  included_messages: number
  included_doctors: number
  price_cents: number
  features: Record<string, boolean>
  active: boolean
  admin_name: string
  admin_email: string
  phone: string
  trial_ends_at: string
  current_period_end: string
  interval: string
  price_cents_locked: number
  usage: {
    appointments: number
    active_doctors: number
    whatsapp_messages: number
    sms_messages: number
  }
  code: string
  percent_off: number
  valid_until: string
  max_redemptions: number
  redeemed_count: number
  number: number
  total_cents: number
  due_at: string
  method: string
  reason: string
  duration_minutes: number
  scope: string
  session_id: string
  ended_at: string
  requested_by: string
  expires_at: string
  action: string
  target_id: string
  created_at: string
  history: { price_cents: number; effective_from: string }[]
}
type ClinicalFields =
  'patient_id' | 'patient' | 'full_name' | 'diagnosis' | 'birth_date' | 'vitals' | 'visit_id'
type NoClinicalFields<T extends never> = T
export type PlatformBoundary = NoClinicalFields<Extract<keyof Row, ClinicalFields>>
type Settings = Record<string, number | string>
const pages: Record<string, string[]> = {
  owner: ['overview', 'demos', 'clinics', 'plans', 'subscriptions', 'support', 'audit'],
  sales: ['demos', 'clinics'],
  support: ['support', 'clinics'],
}
@Component({
  selector: 'clinic-root',
  imports: [Lang, Brand, FormsModule],
  templateUrl: './app.html',
})
class ConsoleApp extends Screen {
  cd = inject(ChangeDetectorRef)
  me = signal<Row | null>(null)
  ready = signal(false)
  token = ''
  challenge = ''
  email = ''
  password = ''
  code = ''
  page = ''
  nav: string[] = []
  fold = innerWidth < 880
  filter = ''
  search = ''
  rows: Row[] = []
  clinics: Row[] = []
  plans: Row[] = []
  coupons: Row[] = []
  settings: Settings = {}
  keys = Object.keys
  stats: Settings = {}
  detail?: Row
  selected?: Row
  action = ''
  endpoint = ''
  method = 'POST'
  fields: string[] = []
  values: Settings = {}
  options: Record<string, string[]> = {
    interval: ['monthly', 'annual'],
    method: ['bank', 'instapay', 'cash'],
    scope: ['read', 'write'],
  }
  dates = ['effective_from', 'valid_until', 'demo_at']
  numbers = ['days', 'duration_minutes', 'percent_off', 'max_redemptions', 'amount', 'price_cents']
  features = ['booking', 'billing', 'reminders', 'patient_file', 'multi_branch']
  pipe = ['new', 'contacted', 'demo_scheduled', 'trial', 'converted', 'rejected']
  last = Date.now()
  refreshFlight?: Promise<void>
  constructor() {
    super()
    window.onpopstate = () => this.go(location.pathname, true)
    for (const ev of ['pointerdown', 'keydown'])
      window.addEventListener(ev, () => {
        if (Date.now() - this.last >= 900000 && this.me()) this.logout()
        this.last = Date.now()
      })
    setInterval(() => {
      if (this.me() && Date.now() - this.last >= 900000) this.logout()
    }, 5000)
    this.run(async () => {
      try {
        await this.refresh()
        await this.enter()
      } catch {
        this.lock()
      } finally {
        this.ready.set(true)
      }
    })
  }
  async apiCall<T = Row[]>(p: string, method = 'GET', data?: object, retry = true): Promise<T> {
    const r = await fetch('/v1/platform' + p, {
      method,
      headers: {
        'X-Requested-With': 'Clinic',
        ...(data ? { 'Content-Type': 'application/json' } : {}),
        ...(this.token ? { Authorization: 'Bearer ' + this.token } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
    })
    if (r.status === 401 && retry && !p.startsWith('/auth/')) {
      try {
        await this.refresh()
      } catch {
        this.lock()
        throw Error('UNAUTHORIZED')
      }
      return this.apiCall<T>(p, method, data, false)
    }
    if (!r.ok) throw Error((await r.json().catch(() => ({}))).error?.code || 'INVALID_REQUEST')
    return p === '/audit/export' ? ((await r.blob()) as T) : r.json()
  }
  refresh() {
    return (this.refreshFlight ??= this.apiCall<{ accessToken: string }>('/auth/refresh', 'POST')
      .then((r) => {
        this.token = r.accessToken
      })
      .finally(() => (this.refreshFlight = undefined)))
  }
  lock() {
    this.token = this.challenge = this.password = this.code = ''
    this.me.set(null)
    this.selected = this.detail = undefined
    this.rows = this.clinics = this.plans = this.coupons = []
    this.action = ''
    history.replaceState(null, '', '/login')
    this.cd.markForCheck()
  }
  logout() {
    void this.apiCall('/auth/logout', 'POST').catch(() => {})
    this.lock()
  }
  login() {
    this.run(async () => {
      if (!this.challenge) {
        this.challenge = (
          await this.apiCall<{ challenge: string }>('/auth/login', 'POST', {
            email: this.email,
            password: this.password,
          })
        ).challenge
        this.password = ''
        history.replaceState(null, '', '/login/mfa')
        return
      }
      this.token = (
        await this.apiCall<{ accessToken: string }>('/auth/mfa/verify', 'POST', {
          challenge: this.challenge,
          code: this.code,
        })
      ).accessToken
      this.challenge = this.code = ''
      this.last = Date.now()
      await this.enter()
    })
  }
  async enter() {
    const me = await this.apiCall<Row>('/me')
    this.me.set(me)
    this.nav = pages[me.role]
    await this.load(location.pathname, true)
  }
  go(path: string, replace = false) {
    if (!this.me()) return
    if (this.busy()) {
      setTimeout(() => this.go(path, replace), 75)
      return
    }
    this.run(() => this.load(path, replace))
  }
  async load(path: string, replace = true) {
    const [, page, id] = path.split('/')
    this.page = this.nav.includes(page) ? page : this.nav[0]
    const url =
      '/' +
      this.page +
      (this.page === 'clinics' && id && /^[a-f0-9-]{36}$/.test(id) ? '/' + id : '')
    if (location.pathname !== url) history[replace ? 'replaceState' : 'pushState'](null, '', url)
    if (innerWidth < 880) this.fold = true
    this.filter = this.search = this.action = ''
    this.selected = this.detail = undefined
    this.rows = []
    this.plans = []
    this.stats = {}
    const get = (p: string) => this.apiCall('/' + p)
    if (['support', 'overview', 'clinics', 'subscriptions'].includes(this.page))
      this.clinics = await get('clinics')
    if (this.page === 'overview') {
      this.stats = await this.apiCall<Settings>('/overview')
      this.rows = (await get('demo-requests')).filter((r) =>
        ['new', 'contacted'].includes(r.status),
      )
    }
    if (this.page === 'demos') {
      this.rows = await get('demo-requests')
      this.plans = await get('catalog')
    }
    if (this.page === 'clinics') {
      this.rows = this.clinics
      if (this.owner()) this.plans = await get('catalog')
      if (url !== '/clinics') this.detail = await this.apiCall<Row>(url)
    }
    if (this.page === 'plans') {
      this.plans = await get('plans')
      this.settings = await this.apiCall<Settings>('/settings')
      for (const k of Object.keys(this.settings))
        if (k.endsWith('_cents')) this.settings[k] = Number(this.settings[k]) / 100
      this.coupons = await get('coupons')
    }
    if (this.page === 'subscriptions') {
      this.rows = await get('subscription-invoices')
      const sum = (s: string) =>
        this.rows.filter((x) => x.status === s).reduce((n, r) => n + Number(r.total_cents), 0)
      this.stats = {
        due: sum('issued') + sum('overdue'),
        collected: sum('paid'),
        overdue: sum('overdue'),
        soon: this.soon().length,
      }
    }
    if (this.page === 'support') {
      this.rows = await get('support-requests')
      for (const r of this.rows)
        if (r.status === 'approved' && +new Date(r.expires_at) <= Date.now()) r.status = 'expired'
    }
    if (this.page === 'audit') this.rows = await get('audit')
    this.cd.markForCheck()
  }
  soon() {
    return this.clinics.filter(
      (c) =>
        ['trial', 'active'].includes(c.status) && +new Date(this.renew(c)) < Date.now() + 604800000,
    )
  }
  renew(c: Row) {
    return c.status === 'trial' ? c.trial_ends_at : c.current_period_end
  }
  date(v: string) {
    return v ? this.l.fmt(v, { dateStyle: 'medium', timeStyle: 'short' }) : '—'
  }
  plan(p: Row) {
    return this.l.lang() === 'ar' ? p.name_ar : p.name_en
  }
  owner() {
    return this.me()?.role === 'owner'
  }
  count(k: string) {
    return this.rows.filter((r) => r.status === k).length
  }
  visible() {
    return this.rows.filter(
      (r) =>
        (!this.filter || r.status === this.filter) &&
        [
          r.name,
          r.clinic_name,
          r.contact_name,
          r.phone_e164,
          r.email,
          r.action,
          r.target_id,
          r.created_at,
          r.admin_email,
          r.number,
        ]
          .join(' ')
          .toLowerCase()
          .includes(this.search.toLowerCase()),
    )
  }
  money(n: number | string) {
    return this.l.money(Number(n))
  }
  label(k: string) {
    return this.l.trans.getTranslation(this.l.lang())[k] ? this.t(k) : k
  }
  ask(action: string, url: string, fields: string[] = [], values: Settings = {}, method = 'POST') {
    this.action = action
    this.endpoint = url
    this.fields = fields
    this.values = {
      interval: 'monthly',
      scope: 'read',
      duration_minutes: 30,
      method: 'bank',
      days: 7,
      ...values,
    }
    this.method = method
    this.error.set('')
    const d = document.querySelector('dialog')!
    d.showModal()
  }
  close() {
    document.querySelector('dialog')?.close()
    this.action = ''
    this.error.set('')
  }
  create(r?: Row) {
    this.ask(r ? 'convert' : 'newClinic', r ? '/demo-requests/' + r.id + '/convert' : '/clinics', [
      ...(r ? [] : ['clinic_name', 'contact_name', 'phone']),
      'slug',
      'email',
      'plan_id',
      'interval',
      'coupon',
    ])
  }
  support(c?: Row) {
    this.ask(
      'askSupport',
      '/support-requests',
      ['clinic_id', 'reason', 'duration_minutes', 'scope'],
      { clinic_id: c?.id || '' },
    )
  }
  clinic(c: Row, a: string) {
    this.ask(
      a,
      '/clinics/' + c.id + '/' + (a === 'cancelPlan' ? 'cancel' : a),
      a === 'extend-trial'
        ? ['days']
        : a === 'change-plan'
          ? ['plan_id', 'interval']
          : ['suspend', 'cancelPlan'].includes(a)
            ? ['name']
            : [],
    )
  }
  saveSettings() {
    try {
      const settings = { ...this.settings }
      for (const k of Object.keys(settings))
        if (k.endsWith('_cents')) settings[k] = cents(settings[k])
      this.submit('/settings', settings, 'PUT')
    } catch (e) {
      this.fail(e)
    }
  }
  save(p: Row) {
    const { included_doctors, included_messages, features, active, name_ar, name_en } = p
    this.submit(
      '/plans/' + p.id,
      { included_doctors, included_messages, features, active, name_ar, name_en },
      'PUT',
    )
  }
  confirm() {
    this.run(async () => {
      const data: Record<string, unknown> = {}
      for (const k of this.fields) {
        const v = this.values[k]
        if (k === 'coupon' && !v) continue
        if (k === 'name' && v !== this.detail?.name) throw Error('INVALID_REQUEST')
        data[k === 'amount' ? 'amount_cents' : k] = this.dates.includes(k)
          ? new Date(v).toISOString()
          : ['amount', 'price_cents'].includes(k)
            ? cents(v)
            : v
      }
      const r = await this.apiCall<Row>(
        this.endpoint,
        this.method,
        this.fields.length || this.action === 'reject' ? data : undefined,
      )
      const path = ['newClinic', 'convert'].includes(this.action)
        ? '/clinics/' + r.id
        : location.pathname
      this.close()
      await this.load(path)
    }, true)
  }
  submit(path: string, data: object, method: string) {
    this.run(async () => {
      await this.apiCall(path, method, data)
      await this.load(location.pathname)
    }, true)
  }
  exportLog() {
    this.run(async () => {
      const link = document.createElement('a')
      link.href = URL.createObjectURL(await this.apiCall<Blob>('/audit/export', 'POST'))
      link.download = 'audit.csv'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    })
  }
  openSupport(r: Row) {
    const target = this.cfg.dashboardBase
    const win = window.open(target + '/support-entry?lang=' + this.l.lang(), '_blank')
    if (!win) {
      this.error.set('NETWORK')
      return
    }
    const ready = (ev: MessageEvent) => {
      if (ev.source !== win || ev.origin !== target || ev.data !== 'ready') return
      window.removeEventListener('message', ready)
      this.run(async () => {
        const res = await this.apiCall<{ accessToken: string }>('/support-sessions', 'POST', {
          request_id: r.id,
        })
        win.postMessage({ support: res.accessToken }, target)
        await this.load('/support')
      }).then(() => {
        if (this.error()) win.close()
      })
    }
    window.addEventListener('message', ready)
    setTimeout(() => window.removeEventListener('message', ready), 30000)
  }
}
fetch('/config.json')
  .then((r) => r.json())
  .then((value) =>
    bootstrapApplication(ConsoleApp, {
      providers: [...setup(false), provideHttpClient(), { provide: config, useValue: value }],
    }),
  )
