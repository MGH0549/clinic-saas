import { Component, ChangeDetectionStrategy, signal, inject, computed } from '@angular/core'
import { RouterLink } from '@angular/router'
import { FormBuilder, ReactiveFormsModule } from '@angular/forms'
import { State } from '../../shared-ui/ui'
import { Staff, type Patient } from '../../shared-data/staff'
import { cents, plus, dateKey } from '../../shared-data/common'
type Invoice = {
  id: string
  patient_id: string
  status: string
  number: number
  total_cents: number
  subtotal_cents: number
  discount_cents: number
  items: { id: string; description: string; qty: number; unit_price_cents: number }[]
  payments: { amount_cents: number; method: string; id: string }[]
}
type Day = { closed_at: string; totals: Record<string, number> }
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, ReactiveFormsModule, State],
  templateUrl: './billing.html',
})
export class Billing extends Staff {
  mode = this.route.snapshot.url[0].path === 'reports' ? 'reports' : this.route.snapshot.url[1].path
  invoices = signal<Invoice[]>([])
  invoice = signal<Invoice | null>(null)
  day = signal<Day | null>(null)
  expenses = signal<{ category: string; amount_cents: number; id: string; spent_at: string }[]>([])
  sources = computed(() => Object.entries(this.stats()?.sources || {}))
  stats = signal<{
    sources: Record<string, number>
    appointments: Record<string, number>
    no_show_rate: number
    revenue_cents: number
  } | null>(null)
  entries = computed(() => Object.entries(this.stats()?.appointments || {}))
  count = computed(() => this.entries().reduce((n, x) => n + x[1], 0))
  patients = signal<Patient[]>([])
  person = signal<Patient | null>(null)
  timer = 0
  methods = ['cash', 'card', 'transfer']
  fb = inject(FormBuilder).nonNullable
  line = () => this.fb.group({ description: '', qty: 1, price: '' })
  items = this.fb.array([this.line()])
  discount = this.fb.control('0')
  amount = this.fb.control('')
  category = this.fb.control('')
  method = this.fb.control('cash')
  from = this.fb.control(plus(this.today, -29))
  to = this.fb.control(this.today)
  key = crypto.randomUUID()
  money = this.l.money
  get subtotal() {
    try {
      return this.items.getRawValue().reduce((s, x) => s + cents(x.price || 0) * x.qty, 0)
    } catch {
      return 0
    }
  }
  get total() {
    try {
      return this.subtotal - cents(this.discount.value || 0)
    } catch {
      return 0
    }
  }
  paid = computed(() => this.invoice()?.payments.reduce((s, x) => s + x.amount_cents, 0) || 0)
  ngOnInit() {
    this.run(() => this.load())
    this.ref.onDestroy(() => clearTimeout(this.timer))
  }
  async load() {
    if (this.mode === 'reports') {
      this.stats.set(
        await this.get('/reports/summary?from=' + this.from.value + '&to=' + this.to.value),
      )
      return
    }
    this.day.set(await this.get('/closings/' + this.today))
    if (this.mode === 'closing') {
      const all = await this.get<ReturnType<typeof this.expenses>>('/expenses?limit=100')
      this.expenses.set(all.filter((x) => dateKey(x.spent_at, this.l.zone()) === this.today))
      return
    }
    if (!this.id) {
      this.invoices.set(await this.get('/invoices?limit=100'))
      return
    }
    if (this.id !== 'new') {
      this.invoice.set(await this.get('/invoices/' + this.id))
      this.amount.setValue(((this.invoice()!.total_cents - this.paid()) / 100).toFixed(2))
    }
    const pid = this.invoice()?.patient_id || this.route.snapshot.queryParams['patient']
    if (pid) this.person.set(await this.get('/patients/' + pid))
  }
  reload() {
    this.run(() => this.load())
  }
  search(v: string) {
    clearTimeout(this.timer)
    this.patients.set([])
    if (v.length >= 2)
      this.timer = window.setTimeout(
        () => this.run(async () => this.patients.set(await this.api.search(v))),
        250,
      )
  }
  create() {
    this.run(async () => {
      if (!this.person() || !this.items.length) throw Error('required')
      const data = {
        patient_id: this.person()!.id,
        discount_cents: cents(this.discount.value || 0),
        items: this.items.getRawValue().map((i) => ({
          description: i.description,
          qty: i.qty,
          unit_price_cents: cents(i.price),
        })),
      }
      const r = await this.write('/invoices', data, 'POST', this.key)
      this.key = crypto.randomUUID()
      await this.go('/billing/invoices/' + r.id)
      this.id = r.id
      await this.load()
    })
  }
  act(action: string) {
    const reason = ['void', 'reopen'].includes(action) ? prompt(this.t('why')) : undefined
    if ((reason !== undefined && !reason?.trim()) || (action === 'close' && !this.ask())) return
    this.run(async () => {
      const path =
        action === 'expenses'
          ? '/expenses'
          : ['close', 'reopen'].includes(action)
            ? '/closings/' + this.today + '/' + action
            : '/invoices/' + this.id + '/' + action
      const body =
        action === 'payments'
          ? { amount_cents: cents(this.amount.value), method: this.method.value }
          : action === 'expenses'
            ? { category: this.category.value, amount_cents: cents(this.amount.value) }
            : reason
              ? { reason }
              : undefined
      await this.write(path, body, 'POST', this.key)
      this.key = crypto.randomUUID()
      this.amount.reset()
      this.category.reset()
      await this.load()
    }, true)
  }
}
