import { Component, ChangeDetectionStrategy } from '@angular/core'
import { Screen, plus } from '../../shared-data/common'
import { Lang, Brand } from '../../shared-ui/ui'
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Lang, Brand],
  template: ` <header class="wrap row site">
      <ui-brand class="grow" />
      <nav class="row">
        @for (k of ['features', 'how', 'faq']; track k) {
          <a [href]="'#' + k">{{ t(k) }}</a>
        }
      </nav>
      <ui-lang /><a class="btn" [href]="cfg.dashboardBase + '/login'">{{ t('login') }}</a
      ><a class="primary btn desktop" [href]="'/' + cfg.demoSlug">{{ t('demoBook') }}</a>
    </header>
    <section class="hero">
      <div class="wrap heroGrid">
        <div class="col pitch">
          <b class="chip green">{{ t('private') }}</b>
          <h1>{{ t('headline') }}</h1>
          <p>{{ t('intro') }}</p>
          <div class="row">
            <a class="btn primary" [href]="'/' + cfg.demoSlug">{{ t('demoBook') }}</a><a
              class="btn"
              [href]="cfg.dashboardBase"
              >{{ t('demoLogin') }}</a
            >
          </div>
        </div>
        <div class="preview col">
          <div class="card col">
            <b>{{ t('demoName') }}</b>
            <div class="row">
              @for (n of [1, 2, 3]; track n) {
                <span [class]="n === 1 ? 'chip green' : 'chip grey'">{{
                  l.fmt(plus(l.today(), n), { weekday: 'long', day: 'numeric' })
                }}</span>
              }
            </div>
            <div class="row">
              @for (h of ['10:00', '11:30', '12:00']; track h) {
                <a
                  [href]="'/' + cfg.demoSlug + '/book'"
                  class="btn grow"
                  [class.primary]="h === '11:30'"
                  >{{ h }}</a
                >
              }
            </div>
          </div>
          <div class="card reminder col">
            <span>{{ t('reminder') }} · 11:30</span>
            <div class="row">
              <b class="chip grow green">{{ t('confirm') }}</b><b class="chip grow red">{{
                t('cancel')
              }}</b>
            </div>
          </div>
        </div>
      </div>
    </section>
    <section class="wrap block" id="how">
      <h2>{{ t('how') }}</h2>
      <div class="grid">
        @for (k of ['share', 'quick', 'auto']; track k) {
          <article class="card col">
            <b class="avatar">{{ $index + 1 }}</b>
            <h3>{{ t(k === 'share' ? 'shareLink' : k) }}</h3>
            <p class="mu">{{ t(k + 'Hint') }}</p>
          </article>
        }
      </div>
    </section>
    <section class="white">
      <div class="wrap block" id="features">
        <h2>{{ t('allTools') }}</h2>
        <div class="grid">
          @for (
            k of ['calendar', 'queue', 'patients', 'invoices', 'reports', 'messages'];
            track k
          ) {
            <article class="card col">
              <h3>{{ t(k) }}</h3>
              <p class="mu">{{ t(k + 'Hint') }}</p>
            </article>
          }
        </div>
      </div>
    </section>
    <section class="wrap block" id="faq">
      <h2>{{ t('faq') }}</h2>
      @for (k of ['noAccount', 'changeFaq', 'tvFaq']; track k) {
        <details class="line">
          <summary>{{ t(k) }}</summary>
          <p class="mu">{{ t(k + 'Hint') }}</p>
        </details>
      }
    </section>
    <footer class="hero">
      <div class="wrap between block">
        <ui-brand /><a class="primary btn" [href]="'/' + cfg.demoSlug">{{ t('demoBook') }}</a>
      </div>
    </footer>`,
})
export class Landing extends Screen {
  plus = plus
}
