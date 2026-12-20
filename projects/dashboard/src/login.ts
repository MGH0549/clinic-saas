import { Component, ChangeDetectionStrategy, signal, inject } from '@angular/core'
import { ReactiveFormsModule, FormBuilder } from '@angular/forms'
import { RouterLink } from '@angular/router'
import { Brand, State, Lang } from '../../shared-ui/ui'
import { Staff } from '../../shared-data/staff'
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, RouterLink, Lang, State, Brand],
  template: ` <main class="authPage">
    <section class="card col login">
      <div class="between"><ui-brand /><ui-lang /></div>
      <h1>{{ t(mode) }}</h1>
      <ui-state [busy]="busy()" [error]="error()" [notice]="notice()" />
      @if (mode === 'recover' && codes().length) {
        <p>{{ t('recovery') }}</p>
        @for (x of codes(); track x) {
          <code>{{ x }}</code>
        }
        <a routerLink="/login" [queryParams]="{ clinic: tenant }">{{ t('login') }}</a>
      } @else if (mode === 'mfa' && auth.me()) {
        @if (codes().length) {
          <p>{{ t('recovery') }}</p>
          @for (x of codes(); track x) {
            <code dir="ltr">{{ x }}</code>
          }
          <a routerLink="/calendar" class="btn primary">{{ t('calendar') }}</a>
        } @else if (secret()) {
          <p>{{ t('authenticator') }}</p>
          <code dir="ltr">{{ secret() }}</code><label
            >{{ t('code') }}<input inputmode="numeric" [formControl]="form.controls.code" /></label
          ><button class="primary" (click)="confirmMfa()">{{ t('confirm') }}</button>
        } @else {
          <button (click)="enroll()">{{ t('enable') }}</button><a routerLink="/calendar">{{
            t('back')
          }}</a>
        }
      } @else {
        <form [formGroup]="form" (ngSubmit)="submit()" class="col">
          @if (!cfg.clinicId || tenant !== cfg.clinicId) {
            <label
              >{{ t('clinicId') }}<input formControlName="clinicId" dir="ltr" required
            /></label>
          }
          <label
            >{{ t('email')
            }}<input type="email" autocomplete="username" formControlName="email" required
          /></label>
          @if (mode !== 'forgot') {
            <label
              >{{ t('password')
              }}<input
                type="password"
                autocomplete="current-password"
                formControlName="password"
                required
            /></label>
          }
          @if (mode === 'recover' && secret()) {
            <p>{{ t('authenticator') }}</p>
            <code>{{ secret() }}</code><label
              >{{ t('code') }}<input formControlName="code" inputmode="numeric" required
            /></label>
          }
          @if (mode === 'login') {
            <details [open]="error() === 'UNAUTHORIZED'">
              <summary>{{ t('mfa') }}</summary>
              <small>{{ t('mfaHint') }}</small><label
                >{{ t('code')
                }}<input dir="ltr" autocomplete="one-time-code" formControlName="code"
              /></label>
            </details>
          }
          <button class="primary" [disabled]="busy() || !net.online()">
            {{ t(mode === 'login' ? 'enter' : 'confirm') }}
          </button>
          @if (mode === 'login') {
            <a routerLink="/forgot" [queryParams]="{ clinic: tenant }">{{ t('forgot') }}</a>
          } @else {
            <a routerLink="/login" [queryParams]="{ clinic: tenant }">{{ t('back') }}</a>
          }
        </form>
        @if (cfg.demo && mode === 'login') {
          <button [disabled]="busy() || !net.online()" (click)="submit(true)">
            {{ t('demoLogin') }}
          </button>
        }
      }
    </section>
  </main>`,
})
export class Login extends Staff {
  mode = this.route.snapshot.url.at(-1)?.path === 'mfa' ? 'mfa' : this.route.snapshot.url[0].path
  tenant = this.route.snapshot.queryParams['clinic'] || this.cfg.clinicId
  form = inject(FormBuilder).nonNullable.group({
    clinicId: this.tenant,
    email: '',
    password: '',
    code: '',
  })
  secret = signal('')
  codes = signal<string[]>([])
  resetToken = this.route.snapshot.params['token'] || location.hash.slice(1)
  ngOnInit() {
    if (this.mode === 'mfa' && !this.auth.me())
      this.run(async () => {
        try {
          await this.auth.load()
        } catch {
          await this.go('/login')
        }
      })
    if (['reset', 'recover'].includes(this.mode))
      history.replaceState(history.state, '', '/' + this.mode)
  }
  submit(demo = false) {
    this.run(async () => {
      const { clinicId, email, password, code } = this.form.getRawValue()
      if (this.mode === 'recover') {
        const result = await this.write<{ secret?: string; codes?: string[] }>('/auth/recover', {
          clinicId,
          email,
          password,
          token: this.resetToken,
          code: this.secret() ? code : undefined,
        })
        this.secret.set(result.secret || '')
        this.codes.set(result.codes || [])
        if (result.codes) this.form.reset()
        return
      }
      if (this.mode === 'forgot' || this.mode === 'reset') {
        await this.write('/auth/password/' + this.mode, {
          clinicId,
          email,
          ...(this.mode === 'reset' ? { password, token: this.resetToken } : {}),
        })
        this.notice.set('saved')
        return
      }
      if (demo) {
        const r = await fetch('/demo-session', {
          method: 'POST',
          headers: { 'X-Requested-With': 'Clinic' },
        })
        if (!r.ok) throw Error('UNAUTHORIZED')
        this.auth.token.set((await r.json()).accessToken)
        await this.auth.load()
      } else await this.auth.login({ clinicId, email, password, code: code || undefined })
      const target = this.route.snapshot.queryParams['return'] || ''
      await this.go(
        this.me()?.mfa_due ? '/login/mfa' : /^\/[a-z]/.test(target) ? target : '/calendar',
      )
    })
  }
  enroll() {
    this.run(async () =>
      this.secret.set((await this.write<{ secret: string }>('/me/mfa/enroll')).secret),
    )
  }
  confirmMfa() {
    this.run(async () => {
      this.codes.set(
        (await this.write<{ codes: string[] }>('/me/mfa/confirm', { code: this.form.value.code }))
          .codes,
      )
      await this.auth.load()
    })
  }
}
