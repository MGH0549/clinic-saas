import { Component, ChangeDetectionStrategy, inject, signal } from '@angular/core'
import { observe } from '../../shared-data/telemetry'
import { bootstrapApplication } from '@angular/platform-browser'
import { RouterOutlet, RouterLink, RouterLinkActive, provideRouter, Routes } from '@angular/router'
import { provideHttpClient, withInterceptors } from '@angular/common/http'
import { Lang, State, Brand } from '../../shared-ui/ui'
import { Language, config, errors, setup } from '../../shared-data/common'
import { Banner, AccountState } from './account'
import { Auth, guard, authInterceptor, setSupport } from '../../shared-data/auth'
@Component({
  selector: 'clinic-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet],
  template: '<router-outlet/>',
})
class Root {}
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [AccountState],
  imports: [Banner, RouterOutlet, RouterLink, RouterLinkActive, Brand, Lang, State],
  template: ` <div class="layout" [class.fold]="fold()">
    <aside class="side">
      <ui-brand />
      <nav class="col">
        @for (n of nav; track n[0]) {
          @if (auth.can(n[2])) {
            <a [routerLink]="n[1]" routerLinkActive="on" (click)="mobileClose()">{{ t(n[0]) }}</a>
          }
        }
      </nav>
      <div class="user col">
        <span>{{ auth.clinic()?.name }}</span><small>{{ t(auth.me()?.role || 'staff') }}</small
        ><button (click)="auth.logout()">{{ t('logout') }}</button>
      </div>
    </aside>
    <main class="work col">
      <header class="between barTop">
        <button class="link" [attr.aria-label]="t('menu')" (click)="fold.set(!fold())">☰</button
        ><b class="grow">{{ auth.clinic()?.name }}</b
        ><a routerLink="/login/mfa">{{ t('mfa') }}</a
        ><ui-lang />
      </header>
      <ui-state /><clinic-banner /><router-outlet />
    </main>
  </div>`,
})
class Shell {
  auth = inject(Auth)
  t = inject(Language).t
  fold = signal(innerWidth < 880)
  nav = [
    ['calendar', '/calendar', 'staff'],
    ['appointments', '/appointments', 'staff'],
    ['queue', '/queue', 'staff'],
    ['patients', '/patients', 'staff'],
    ['invoices', '/billing/invoices', 'billing'],
    ['closing', '/billing/closing', 'billing'],
    ['messages', '/messages', 'billing'],
    ['reports', '/reports', 'admin'],
    ['settings', '/settings', 'admin'],
    ['support', '/settings/support', 'admin'],
    ['subscription', '/subscription', 'admin'],
  ]
  mobileClose() {
    if (innerWidth < 880) this.fold.set(true)
  }
}
const pages: Routes = [
  ...['calendar', 'appointments'].map((path) => ({
    path,
    loadComponent: () => import('./calendar').then((m) => m.Calendar),
  })),
  { path: 'queue', loadComponent: () => import('./queue').then((m) => m.Queue) },
  ...['patients', 'patients/:id'].map((path) => ({
    path,
    loadComponent: () => import('./patients').then((m) => m.Patients),
  })),
  {
    path: 'visits/:id',
    data: { role: 'clinical' },
    loadComponent: () => import('./visit').then((m) => m.Visit),
  },
  ...['billing/invoices', 'billing/invoices/:id', 'billing/closing', 'reports'].map((path) => ({
    path,
    data: { role: path === 'reports' ? 'admin' : 'billing' },
    loadComponent: () => import('./billing').then((m) => m.Billing),
  })),
  ...['settings/support', 'subscription'].map((path) => ({
    path,
    data: { role: 'admin' },
    loadComponent: () => import('./account').then((m) => m.Account),
  })),
  ...['messages', 'settings', 'settings/:section'].map((path) => ({
    path,
    data: { role: path === 'messages' ? 'billing' : 'admin' },
    loadComponent: () => import('./settings').then((m) => m.Settings),
  })),
]
const routes: Routes = [
  ...['login', 'login/mfa', 'forgot', 'recover', 'reset', 'reset/:token'].map((path) => ({
    path,
    loadComponent: () => import('./login').then((m) => m.Login),
  })),
  { path: 'tv/:slug', loadComponent: () => import('./queue').then((m) => m.TV) },
  { path: '', component: Shell, canActivateChild: [guard], children: pages },
  { path: '**', redirectTo: 'calendar' },
]
fetch('/config.json', { cache: 'no-store' })
  .then((r) => r.json())
  .then((value) => {
    if (location.pathname === '/support-entry') {
      if (!opener || !value.ownerBase) throw Error('UNAUTHORIZED')
      return new Promise((resolve) => {
        const receive = (e: MessageEvent) => {
          if (
            e.origin !== value.ownerBase ||
            e.source !== opener ||
            typeof e.data?.support !== 'string'
          )
            return
          window.removeEventListener('message', receive)
          window.opener = null
          setSupport(e.data.support)
          history.replaceState(null, '', '/calendar' + location.search)
          resolve(value)
        }
        window.addEventListener('message', receive)
        opener.postMessage('ready', value.ownerBase)
      })
    }
    observe(value.sentryDsn, false)
    return value
  })
  .then((value) =>
    bootstrapApplication(Root, {
      providers: [
        ...setup(),
        { provide: config, useValue: value },
        provideRouter(routes),
        provideHttpClient(withInterceptors([errors, authInterceptor])),
      ],
    }),
  )
