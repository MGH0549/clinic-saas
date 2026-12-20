import { Component, signal, ChangeDetectionStrategy } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Staff } from '../../shared-data/staff'
type Device = {
  state: string
  demo: boolean
  number?: string
  qr?: string
  sending: boolean
  target?: string
  sent: number
  failed: number
}
@Component({
  selector: 'clinic-whatsapp',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  styles: [
    `
      :host {
        display: block;
        margin-bottom: 16px;
      }
      .device {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 24px;
      }
      .device .col {
        flex: 1;
        min-width: min(100%, 275px);
      }
      img {
        width: min(100%, 320px);
        height: auto;
        border: 1px solid var(--line);
        border-radius: 14px;
        margin: auto;
      }
      .device p {
        max-width: 72ch;
        line-height: 1.7;
      }
      .device label {
        max-width: 320px;
      }
      .device [role='alert'] {
        color: #a31e25;
      }
    `,
  ],
  template: `@if (device(); as d) {
      @if (d.state !== 'waCloud') {
        <section class="card device noprint">
          <div class="col">
            <div class="row">
              <h2>{{ t('waTitle') }}</h2>
              <span
                class="chip"
                [class.green]="d.state === 'waReady'"
                [class.amber]="d.state !== 'waReady'"
                role="status"
                >{{ t(d.state) }} <bdi>{{ d.number }}</bdi></span
              >
            </div>
            @if (d.state === 'waReady') {
              <div class="row">
                <b class="chip" [class.green]="d.sending" [class.amber]="!d.sending"
                  >{{ t(d.sending ? 'waEnabled' : 'waPaused') }} <bdi>{{ d.target }}</bdi></b
                >{{ t('sent') }} · {{ d.sent }} &nbsp; {{ t('failed') }} · {{ d.failed }}
              </div>
              <p>{{ t(d.demo ? 'waDemoHint' : 'waLiveHint') }}</p>
              @if (d.demo && !d.sending) {
                <label
                  >{{ t('waTarget')
                  }}<input
                    [(ngModel)]="target"
                    dir="ltr"
                    type="tel"
                    placeholder="+20…"
                    autocomplete="off"
                /></label>
              }
              <div class="row">
                <button type="button" [disabled]="busy()" (click)="act('test')">
                  {{ t('waTest') }}
                </button>
                @if (d.sending) {
                  <button type="button" [disabled]="busy()" (click)="act('pause')">
                    {{ t('waPause') }}
                  </button>
                } @else {
                  <button
                    type="button"
                    class="primary"
                    [disabled]="busy() || (d.demo && !target.trim())"
                    (click)="act('enable')"
                  >
                    {{ t('waEnable') }}
                  </button>
                }
              </div>
            } @else {
              <p class="mu">{{ t('waWarn') }}</p>
              @if (d.state === 'waScan') {
                <p>{{ t('waHelp') }}</p>
              }
              @if (d.state === 'waStarting') {
                <progress [attr.aria-label]="t('waStarting')"></progress>
              }
            }
            <div class="row">
              @if (['waOff', 'waError'].includes(d.state)) {
                <button class="primary" type="button" [disabled]="busy()" (click)="act('connect')">
                  {{ t('waConnect') }}
                </button>
              } @else {
                <button
                  type="button"
                  class="danger"
                  [disabled]="busy()"
                  (click)="act('disconnect')"
                >
                  {{ t(d.state === 'waScan' || d.state === 'waStarting' ? 'cancel' : 'waUnlink') }}
                </button>
              }
            </div>
            @if (d.state === 'waError' || d.state === 'waReady') {
              <small>{{ t('waExpired') }}</small>
            }
            @if (notice()) {
              <b role="status">{{ t(notice()) }}</b>
            }
          </div>
          @if (d.qr) {
            <img width="320" height="320" [src]="d.qr" [alt]="t('waScan')" />
          }
        </section>
      }
    }
    @if (error()) {
      <p role="alert">
        {{ t(error()) }} <button type="button" (click)="refresh()">{{ t('retry') }}</button>
      </p>
    }`,
})
export class WhatsApp extends Staff {
  device = signal<Device | null>(null)
  target = ''
  timer?: ReturnType<typeof setTimeout>
  version = 0
  constructor() {
    super()
    this.ref.onDestroy(() => clearTimeout(this.timer))
    void this.refresh()
  }
  async refresh() {
    clearTimeout(this.timer)
    const v = ++this.version
    try {
      const data = await this.get<Device>('/whatsapp/status')
      if (v !== this.version || this.ref.destroyed) return
      this.device.set(data)
      if (this.error() === 'NETWORK') this.error.set('')
      if (!['waCloud', 'waOff', 'waError'].includes(data.state))
        this.timer = setTimeout(
          () => this.refresh(),
          ['waStarting', 'waScan'].includes(data.state) ? 3000 : 10000,
        )
    } catch (e) {
      if (!this.ref.destroyed && v === this.version) {
        this.device.set(null)
        this.fail(e)
      }
    }
  }
  act(action: string) {
    if (action === 'enable' && !this.ask('waConfirm')) return
    if (action === 'disconnect' && this.device()?.number && !this.ask('waDisconnectConfirm')) return
    this.run(async () => {
      this.version++
      clearTimeout(this.timer)
      try {
        await this.write(
          '/whatsapp/' + action,
          action === 'enable'
            ? { confirm: true, phone: this.target.trim() || undefined }
            : undefined,
        )
        if (action === 'test') this.notice.set('waTestSent')
        if (action === 'disconnect') this.target = ''
      } finally {
        await this.refresh()
      }
    })
  }
}
