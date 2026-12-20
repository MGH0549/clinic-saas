import { Component, inject, signal, Injectable } from '@angular/core'
import { Staff } from '../../shared-data/staff'
import { Screen } from '../../shared-data/common'
import { Auth } from '../../shared-data/auth'
type Request = {
  id: string
  session_id: string
  status: string
  reason: string
  email: string
  scope: string
  duration_minutes: number
  expires_at: string
}
type Subscription = {
  status: string
  name_ar: string
  name_en: string
  interval: string
  current_period_end: string
  trial_ends_at: string
  price_cents_locked: number
  included_doctors: number
  included_messages: number
  usage: {
    active_doctors: number
    appointments: number
    whatsapp_messages: number
    sms_messages: number
  }
  invoices: { number: number; status: string; total_cents: number; due_at: string }[]
}
@Injectable()
export class AccountState extends Screen {
  auth = inject(Auth)
  requests = signal<Request[]>([])
  plan = signal<Subscription | null>(null)
  constructor() {
    super()
    const poll = () => {
      if (!document.hidden && this.auth.can('admin') && !this.auth.me()?.support) this.load()
    }
    poll()
    const timer = setInterval(poll, 5000)
    this.ref.onDestroy(() => clearInterval(timer))
  }
  load() {
    this.run(async () => {
      this.requests.set(await this.get<Request[]>('/support-requests'))
      this.plan.set(await this.get<Subscription>('/subscription'))
    })
  }
  decide(r: Request, a: string) {
    const write = r.scope === 'write'
    if (write && a === 'approve' && !confirm(this.t('approveWrite'))) return
    this.run(async () => {
      await this.api.post(
        '/support-requests/' + r.id + '/' + a,
        a === 'approve' ? { write } : undefined,
      )
      this.requests.set(await this.get<Request[]>('/support-requests'))
    })
  }
  left(r: Request) {
    return Math.max(0, Math.ceil((+new Date(r.expires_at) - Date.now()) / 60000))
  }
}
@Component({
  selector: 'clinic-banner',
  template: ` @if (s.auth.me()?.support) {
      <strong class="card amber">{{ s.t('session') }}</strong>
    } @else {
      @if (s.plan(); as p) {
        @if (['past_due', 'suspended', 'cancelled', 'expired'].includes(p.status)) {
          <strong class="card amber"
            >{{ s.t('subscription') }} · {{ s.t(p.status) }}
            {{ p.status === 'past_due' ? '' : s.t('READ_ONLY') }}</strong
          >
        }
      }
      @for (r of s.requests(); track r.id) {
        @if (r.status === 'approved' && r.session_id) {
          <div class="card amber between" role="status">
            <b
              >{{ s.t('session') }} · {{ r.email }} ·
              {{ s.t(r.scope === 'read' ? 'readOnly' : 'write') }} · {{ s.t('remaining') }}
              {{ s.left(r) }}</b
            ><button class="danger" (click)="s.decide(r, 'revoke')">{{ s.t('revoke') }}</button>
          </div>
        }
      }
    }`,
})
export class Banner {
  s = inject(AccountState)
}
@Component({
  template: `<section class="col">
    @if (s.error()) {
      <p role="alert">{{ t(s.error()) }}</p>
    }
    @if (support) {
      <h1>{{ t('support') }}</h1>
      @for (r of s.requests(); track r.id) {
        <article class="card col">
          <div class="between">
            <strong>{{ r.email }}</strong
            ><span class="chip">{{ t(r.status) }}</span>
          </div>
          <p>{{ r.reason }}</p>
          <div class="row">
            <b
              >{{ t(r.scope === 'read' ? 'readOnly' : 'write') }} · {{ r.duration_minutes }}
              {{ t('minutes') }}</b
            >
            @if (r.status === 'pending') {
              @for (a of ['approve', 'deny']; track a) {
                <button [class.primary]="a === 'approve'" (click)="s.decide(r, a)">
                  {{ t(a) }}
                </button>
              }
            }
            @if (r.status === 'approved') {
              <button (click)="s.decide(r, 'revoke')">{{ t('revoke') }}</button>
            }
          </div>
        </article>
      } @empty {
        <p>{{ t('empty') }}</p>
      }
    } @else if (s.plan(); as p) {
      <h1>{{ t('subscription') }}</h1>
      @if (p.usage) {
        <article class="card col">
          <h2>{{ l.lang() === 'ar' ? p.name_ar : p.name_en }} · {{ t(p.status) }}</h2>
          <b>{{ l.money(p.price_cents_locked) }} / {{ t('monthly') }} · {{ t(p.interval) }}</b>
          <p>
            {{ t('renewal') }} ·
            {{
              l.fmt(p.status === 'trial' ? p.trial_ends_at : p.current_period_end, {
                dateStyle: 'long',
              })
            }}
          </p>
        </article>
        <h2>{{ t('usage') }}</h2>
        <div class="grid">
          <b class="card"
            >{{ t('doctors') }} · {{ p.usage.active_doctors }} / {{ p.included_doctors }}</b
          ><b class="card"
            >{{ t('whatsapp') }} · {{ p.usage.whatsapp_messages }} / {{ p.included_messages }}</b
          ><b class="card">{{ t('appointments') }} · {{ p.usage.appointments }}</b>
        </div>
        <h2>{{ t('invoices') }}</h2>
        @for (i of p.invoices; track i.number) {
          <div class="card between">
            <b>#{{ i.number }}</b
            >{{ l.money(+i.total_cents) }} · {{ l.fmt(i.due_at, { dateStyle: 'medium' })
            }}<span class="chip">{{ t(i.status) }}</span>
          </div>
        } @empty {
          {{ t('empty') }}
        }
      } @else {
        {{ t('empty') }}
      }
    }
  </section>`,
})
export class Account extends Staff {
  support = this.route.snapshot.url.at(-1)?.path === 'support'
  s = inject(AccountState)
  constructor() {
    super()
    this.s.load()
  }
}
