import {
  inject,
  Injectable,
  signal,
  Directive,
  TemplateRef,
  ViewContainerRef,
  input,
  effect,
} from '@angular/core'
import { Router, type CanActivateFn } from '@angular/router'
import { HttpInterceptorFn, HttpErrorResponse } from '@angular/common/http'
import { catchError, from, switchMap, throwError } from 'rxjs'
import { Api, config } from './common'
let initialSupport = ''
export function setSupport(token: string) {
  initialSupport = token
}
export type Actor = {
  support?: boolean
  user_id: string
  clinic_id: string
  role: 'clinic_admin' | 'receptionist' | 'doctor'
  mfa_due: boolean
}
export type Clinic = {
  id: string
  name: string
  slug: string
  phone: string
  logo_url: string
  address: string
  locale: string
  timezone: string
  settings: Record<string, boolean | number>
}
@Injectable({ providedIn: 'root' })
export class Auth {
  api = inject(Api)
  router = inject(Router)
  schedule?: {
    date: string
    doctors: import('./staff').Doctor[]
    services: import('./staff').Service[]
    items: import('./staff').Appointment[]
  }
  support = !!initialSupport
  token = signal(initialSupport)
  me = signal<Actor | null>(null)
  clinic = signal<Clinic | null>(null)
  locked = signal(false)
  private refreshFlight?: Promise<string>
  private generation = 0
  private last = Date.now()
  constructor() {
    initialSupport = ''
    if (this.support) {
      const timer = setInterval(() => {
        if (!this.token()) {
          clearInterval(timer)
          return
        }
        this.api.get('/me').catch(() => {
          this.clear()
          window.close()
        })
      }, 5000)
    }
    for (const event of ['pointerdown', 'keydown', 'touchstart'])
      window.addEventListener(event, () => (this.last = Date.now()), { passive: true })
    setInterval(() => {
      if (this.me() && Date.now() - this.last > 1800000) this.logout()
    }, 10000)
  }
  can = (p: string) => {
    if (this.support && p === 'admin') return false
    let role = this.me()?.role
    return (
      !!role &&
      (role === 'clinic_admin' ||
        p === 'staff' ||
        (p === 'clinical' && role === 'doctor') ||
        (p === 'billing' && role === 'receptionist'))
    )
  }
  refresh() {
    if (this.support) {
      this.clear()
      return Promise.reject(Error('UNAUTHORIZED'))
    }
    const generation = this.generation
    return (this.refreshFlight ??= this.api
      .post<{ accessToken: string }>('/auth/refresh')
      .then((r) => {
        if (generation !== this.generation) throw Error('UNAUTHORIZED')
        this.token.set(r.accessToken)
        return r.accessToken
      })
      .catch((e) => {
        this.clear()
        throw e
      })
      .finally(() => (this.refreshFlight = undefined)))
  }
  async load() {
    if (!this.token()) await this.refresh()
    const me = await this.api.get<Actor>('/me')
    this.me.set(me)
    if (!me.mfa_due) {
      const clinic = await this.api.get<Clinic>('/clinic')
      this.clinic.set(clinic)
      this.api.l.zone.set(clinic.timezone)
      this.api.l.indic.set(!!clinic.settings.indic)
    }
    this.last = Date.now()
    this.locked.set(false)
  }
  async login(credentials: object) {
    const r = await this.api.post<{ accessToken: string }>('/auth/login', credentials)
    this.token.set(r.accessToken)
    await this.load()
  }
  clear() {
    this.schedule = undefined
    this.generation++
    this.token.set('')
    this.me.set(null)
    this.clinic.set(null)
  }
  logout() {
    this.clear()
    this.locked.set(true)
    if (this.support) {
      window.close()
      return
    }
    void this.api.post('/auth/logout').catch(() => {})
    void this.router.navigateByUrl('/login')
  }
}
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const cfg = inject(config)
  if (
    !req.url.startsWith(cfg.apiBase + '/') ||
    req.url.startsWith(cfg.apiBase + '/auth/') ||
    req.url.startsWith(cfg.apiBase + '/public/')
  )
    return next(req)
  const auth = inject(Auth),
    token = auth.token()
  const send = (value: string) =>
    next(req.clone({ setHeaders: { Authorization: 'Bearer ' + value } }))
  return send(token).pipe(
    catchError((e: HttpErrorResponse) => {
      if (e.status !== 401 || !token) return throwError(() => e)
      return from(
        auth.token() && token !== auth.token() ? Promise.resolve(auth.token()) : auth.refresh(),
      ).pipe(
        switchMap(send),
        catchError((err) => {
          if (!auth.token() || err.status === 401) {
            auth.clear()
            void auth.router.navigate(['/login'], {
              queryParams: { return: auth.router.url.split('?')[0] },
            })
          }
          return throwError(() => err)
        }),
      )
    }),
  )
}
export const guard: CanActivateFn = async (route, state) => {
  const auth = inject(Auth),
    router = inject(Router)
  try {
    if (!auth.me()) {
      if (auth.locked()) throw Error()
      await auth.load()
    }
    if (auth.me()?.mfa_due) return router.parseUrl('/login/mfa')
    return auth.can(route.data['role'] ?? 'staff') || router.parseUrl('/calendar')
  } catch {
    return router.createUrlTree(['/login'], { queryParams: { return: state.url.split('?')[0] } })
  }
}
@Directive({ selector: '[can]' })
export class Can {
  can = input.required<string>()
  auth = inject(Auth)
  template = inject(TemplateRef)
  view = inject(ViewContainerRef)
  constructor() {
    effect(() => {
      this.view.clear()
      if (this.auth.can(this.can())) this.view.createEmbeddedView(this.template)
    })
  }
}
