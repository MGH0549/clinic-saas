import {
  Component,
  inject,
  makeStateKey,
  TransferState,
  provideAppInitializer,
  signal,
} from '@angular/core'
import { provideRouter, RouterOutlet, ActivatedRoute } from '@angular/router'
import { provideHttpClient } from '@angular/common/http'
import { provideClientHydration } from '@angular/platform-browser'
import { Language, setup, config, Screen, plus, type Config } from '../../shared-data/common'
import { Lang, Brand } from '../../shared-ui/ui'
interface Price {
  id: string
  name_ar: string
  name_en: string
  price_cents: number
  included_doctors: number
  included_messages: number
  features: Record<string, boolean>
}
const key = makeStateKey<Price[]>('pricing')
@Component({ selector: 'clinic-root', imports: [RouterOutlet], template: '<router-outlet/>' })
export class Root {}
@Component({ imports: [Lang, Brand], templateUrl: './home.html' })
class Home extends Screen {
  page = inject(ActivatedRoute).snapshot.routeConfig?.path || ''
  plus = plus
  plans = inject(TransferState).get(key, [])
  features = ['booking', 'reminders', 'patient_file', 'billing', 'multi_branch']
  fields = ['clinic_name', 'contact_name', 'phone', 'specialty', 'doctors_range', 'preferred_time']
  options: Record<string, string[]> = {
    specialty: ['dental', 'skin', 'kids', 'eyes', 'physio', 'other'],
    doctors_range: ['1', '2–3', '4+'],
    preferred_time: ['morning', 'afternoon', 'evening'],
  }
  wa =
    'https://wa.me/' + (this.cfg.contact || '') + '?text=' + encodeURIComponent(this.t('bookDemo'))
  attempted = signal(false)
  result = signal<Record<string, string> | null>(null)
  request = ''
  last = ''
  constructor() {
    super()
    const doc = this.l.doc,
      url = this.cfg.marketingBase + '/' + this.page
    doc.title = this.t('brand') + ' | ' + this.t(this.page || 'pitch')
    if (!this.client) {
      const link = doc.createElement('link')
      link.rel = 'canonical'
      link.href = url
      doc.head.appendChild(link)
      for (const [n, v] of Object.entries({
        description: this.t('pitchHint'),
        'og:title': doc.title,
        'og:url': url,
        'og:image': this.cfg.marketingBase + '/assets/clinic.svg',
        'og:description': this.t('pitchHint'),
      })) {
        const m = doc.createElement('meta')
        m.setAttribute(n === 'description' ? 'name' : 'property', n)
        m.content = v
        doc.head.appendChild(m)
      }
      const s = doc.createElement('script')
      s.type = 'application/ld+json'
      s.textContent = JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'Organization',
        name: this.t('brand'),
        url: this.cfg.marketingBase,
      })
      doc.head.appendChild(s)
    }
  }
  send(form: HTMLFormElement) {
    this.attempted.set(true)
    if (!form.checkValidity()) {
      form.querySelector<HTMLElement>(':invalid')?.focus()
      return
    }
    const data = Object.fromEntries(new FormData(form)) as Record<string, string>
    if (data['website']) return
    const body = JSON.stringify({ ...data, consent: true })
    if (this.last !== body) {
      this.last = body
      this.request = crypto.randomUUID()
    }
    this.run(async () => {
      const r = await fetch('/v1/public/demo-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': this.request },
        body,
      })
      if (!r.ok) throw Error('NETWORK')
      this.result.set(data)
      window.dispatchEvent(new Event('demo_form_submitted'))
    })
  }
}
export const providers = (v: Config) => [
  ...setup(false),
  { provide: config, useValue: v },
  provideHttpClient(),
  provideClientHydration(),
  provideRouter(['', 'privacy', 'terms'].map((path) => ({ path, component: Home }))),
  provideAppInitializer(async () => {
    const state = inject(TransferState)
    if (state.hasKey(key) || /\/(privacy|terms)/.test(inject(Language).request?.url || '')) return
    try {
      const res = await fetch(v.apiBase + '/public/plans', { signal: AbortSignal.timeout(3500) })
      if (res.ok) state.set(key, await res.json())
    } catch {
      /* contact fallback */
    }
  }),
]
