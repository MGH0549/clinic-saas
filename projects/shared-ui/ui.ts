import { Component, ChangeDetectionStrategy, inject, input } from '@angular/core'
import { Language, Network } from '../shared-data/common'
import { MatProgressBarModule } from '@angular/material/progress-bar'
@Component({
  selector: 'ui-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatProgressBarModule],
  template: ` @if (!net.online()) {
      <div class="alert" role="alert">{{ l.t('offline') }}</div>
    }
    @if (net.update()) {
      <button (click)="net.reload()">{{ l.t('update') }}</button>
    }
    @if (busy()) {
      <mat-progress-bar mode="indeterminate" [attr.aria-label]="l.t('loading')" />
    }
    @if (error()) {
      <div class="alert" role="alert">{{ l.t(error()) }}</div>
    }
    @if (notice()) {
      <div class="toast" role="status">{{ l.t(notice()) }}</div>
    }`,
})
export class State {
  l = inject(Language)
  net = inject(Network)
  busy = input(false)
  error = input('')
  notice = input('')
}
@Component({
  selector: 'ui-lang',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<button
    class="link"
    (click)="l.toggle()"
    type="button"
    [attr.lang]="l.lang() === 'ar' ? 'en' : 'ar'"
  >
    {{ l.t('switch') }}
  </button>`,
})
export class Lang {
  l = inject(Language)
}
@Component({
  selector: 'ui-brand',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<strong class="row brand"
    ><span class="mark">{{ l.t('letter') }}</span
    >{{ l.t('brand') }}</strong
  >`,
})
export class Brand {
  l = inject(Language)
}
