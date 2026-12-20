import { ErrorHandler } from '@angular/core'
import { SafeErrors } from './telemetry'
import { DOCUMENT, isPlatformBrowser } from '@angular/common'
import {
  Injectable,
  inject,
  signal,
  REQUEST,
  PLATFORM_ID,
  InjectionToken,
  DestroyRef,
  provideAppInitializer,
} from '@angular/core'
import { HttpClient, HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http'
import { provideTransloco, TranslocoService } from '@jsverse/transloco'
import { firstValueFrom, of, throwError, catchError } from 'rxjs'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { provideServiceWorker, SwUpdate } from '@angular/service-worker'
import ar from '../shared-ui/assets/i18n/ar.json'
import en from '../shared-ui/assets/i18n/en.json'
import type { paths } from './api.generated'
export type PublicClinic =
  paths['/v1/public/clinics/{slug}']['get']['responses'][200]['content']['application/json']
export type Slot = { startsAt: string; endsAt: string; doctorId?: string }
export type Item = { id: string; [key: string]: unknown }
export type Config = {
  ownerBase?: string
  marketingBase?: string
  contact?: string
  apiBase: string
  dashboardBase: string
  publicBase: string
  clinicId: string
  demoSlug: string
  demo?: boolean
  turnstileSiteKey?: string
  sentryDsn: string
}
export const config = new InjectionToken<Config>('runtime')
export const browser = () => isPlatformBrowser(inject(PLATFORM_ID))
export function setup(worker = true) {
  return [
    { provide: ErrorHandler, useClass: SafeErrors },
    provideTransloco({
      config: {
        availableLangs: ['ar', 'en'],
        defaultLang: 'ar',
        reRenderOnLangChange: true,
        prodMode: true,
      },
      loader: class {
        getTranslation(lang: string) {
          return of(lang === 'ar' ? ar : en)
        }
      },
    }),
    provideServiceWorker('ngsw-worker.js', {
      enabled: worker && typeof window !== 'undefined' && !location.hostname.startsWith('127.'),
      registrationStrategy: 'registerWhenStable:20000',
    }),
    provideAppInitializer(() => {
      inject(Language)
    }),
  ]
}
export const dateKey = (d: Date | string | number, zone = 'Africa/Cairo') =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(d))
export function plus(day: string, n: number) {
  const d = new Date(day + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
export function cents(v: string | number) {
  const parts = String(v).trim().split('.')
  if (!/^\d+(\.\d{1,2})?$/.test(String(v).trim())) throw new Error('INVALID_REQUEST')
  return Number(parts[0]) * 100 + Number((parts[1] || '').padEnd(2, '0'))
}
@Injectable({ providedIn: 'root' })
export class Language {
  doc = inject(DOCUMENT)
  client = browser()
  trans = inject(TranslocoService)
  request = inject(REQUEST, { optional: true })
  preference =
    new URL(
      this.request?.url || (this.client ? location.href : 'http://localhost'),
    ).searchParams.get('lang') ||
    (this.request?.headers.get('cookie') || (this.client ? this.doc.cookie : '')).match(
      /(?:^|; )clinic_lang=(ar|en)/,
    )?.[1]
  lang = signal('ar')
  zone = signal('Africa/Cairo')
  indic = signal(false)
  constructor() {
    this.trans.setTranslation(ar, 'ar')
    this.trans.setTranslation(en, 'en')
    this.set(this.preference || 'ar', false)
  }
  set(lang: string, persist = true) {
    const l = lang === 'en' ? 'en' : 'ar'
    this.lang.set(l)
    this.trans.setActiveLang(l)
    this.doc.documentElement.lang = l
    this.doc.documentElement.dir = l === 'ar' ? 'rtl' : 'ltr'
    if (persist && this.client) {
      this.preference = l
      this.doc.cookie = 'clinic_lang=' + l + '; Path=/; SameSite=Lax; Max-Age=31536000'
      const u = new URL(location.href)
      if (u.searchParams.has('lang')) {
        u.searchParams.delete('lang')
        history.replaceState(history.state, '', u)
      }
    }
  }
  toggle() {
    this.set(this.lang() === 'ar' ? 'en' : 'ar')
  }
  t = (key: string) => this.trans.translate<string>(key, {}, this.lang())
  locale = () => this.lang() + '-EG-u-nu-' + (this.indic() ? 'arab' : 'latn')
  fmt = (
    v: string | Date | number,
    options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long', weekday: 'long' },
  ) =>
    new Intl.DateTimeFormat(this.locale(), { timeZone: this.zone(), ...options }).format(
      new Date(typeof v === 'string' && v.length === 10 ? v + 'T10:00Z' : v),
    )
  clock = (v: string | Date | number) =>
    this.fmt(v, { hour: 'numeric', minute: '2-digit', hour12: true })
  money = (n: number) =>
    new Intl.NumberFormat(this.locale(), {
      style: 'currency',
      currency: 'EGP',
      maximumFractionDigits: 2,
      minimumFractionDigits: 0,
    }).format(n / 100)
  today = () => dateKey(Date.now(), this.zone())
}
export class ApiError extends Error {}
export const errors: HttpInterceptorFn = (req, next) => {
  const l = inject(Language)
  return next(req.clone({ setHeaders: { 'Accept-Language': l.lang() } })).pipe(
    catchError((e: HttpErrorResponse) =>
      throwError(
        () =>
          new ApiError(e.error?.error?.code || (e.status === 0 ? 'NETWORK' : 'INVALID_REQUEST')),
      ),
    ),
  )
}
@Injectable({ providedIn: 'root' })
export class Api {
  private http = inject(HttpClient)
  cfg = inject(config)
  l = inject(Language)
  request<T>(method: string, path: string, body?: unknown, key?: string, ref?: DestroyRef) {
    const req = this.http.request<T>(method, this.cfg.apiBase + path, {
      body,
      withCredentials: true,
      headers: { ...(key ? { 'Idempotency-Key': key } : {}), 'X-Requested-With': 'Clinic' },
    })
    return firstValueFrom(ref ? req.pipe(takeUntilDestroyed(ref)) : req)
  }
  get<T>(p: string, ref?: DestroyRef) {
    return this.request<T>('GET', p, undefined, undefined, ref)
  }
  post<T = Item>(p: string, b?: unknown, k?: string) {
    return this.request<T>('POST', p, b, k)
  }
  search<T>(text: string, cursor = '', limit = 30) {
    return firstValueFrom(
      this.http.get<T>(
        this.cfg.apiBase + '/patients?limit=' + limit + (cursor ? '&cursor=' + cursor : ''),
        { headers: { 'X-Patient-Search': encodeURIComponent(text) } },
      ),
    )
  }
  blob(p: string) {
    return firstValueFrom(this.http.get(this.cfg.apiBase + p, { responseType: 'blob' }))
  }
}
export function download(data: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(data)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 3000)
}
@Injectable({ providedIn: 'root' })
export class Network {
  online = signal(true)
  update = signal(false)
  constructor() {
    if (browser()) {
      const set = () => this.online.set(navigator.onLine)
      set()
      window.addEventListener('online', set)
      window.addEventListener('offline', set)
      inject(SwUpdate, { optional: true })?.versionUpdates.subscribe((e) => {
        if (e.type === 'VERSION_READY') this.update.set(true)
      })
    }
  }
  reload() {
    location.reload()
  }
}
export abstract class Screen {
  api = inject(Api)
  l = inject(Language)
  t = this.l.t
  cfg = inject(config)
  net = inject(Network)
  ref = inject(DestroyRef)
  client = browser()
  busy = signal(false)
  error = signal('')
  notice = signal('')
  async run(fn: () => Promise<unknown>, saved = false) {
    if (this.busy()) return
    this.error.set('')
    this.notice.set('')
    this.busy.set(true)
    try {
      await fn()
      if (saved) {
        this.notice.set('saved')
        setTimeout(() => this.notice.set(''), 3000)
      }
    } catch (e) {
      this.fail(e)
    } finally {
      this.busy.set(false)
    }
  }
  fail(e: unknown) {
    const code = e instanceof Error ? e.message : ''
    this.error.set(Object.hasOwn(en, code) ? code : 'INVALID_REQUEST')
  }
  get<T>(p: string) {
    return this.api.get<T>(p, this.ref)
  }
}
