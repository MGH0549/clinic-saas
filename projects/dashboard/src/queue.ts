import { Component, ChangeDetectionStrategy, signal } from '@angular/core'
import { RouterLink } from '@angular/router'
import { State, Lang } from '../../shared-ui/ui'
import { Staff, stream, chime, type Patient } from '../../shared-data/staff'
import { type Item } from '../../shared-data/common'
type Ticket = Item & {
  patient_id: string
  appointment_id: string
  status: string
  ticket_number: number
  counter: string
}
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [State, RouterLink],
  template: ` <section class="section">
    <div class="between">
      <h1>{{ t('queue') }} · {{ t('today') }}</h1>
      <div class="row">
        <span [class]="live.connected() ? 'chip green' : 'chip amber'">{{
          t(live.connected() ? 'live' : 'reconnect')
        }}</span>
        <a class="btn" target="_blank" [routerLink]="['/tv', clinic()?.slug]">{{ t('openTV') }}</a>
        @if (can('billing')) {
          <button class="primary" (click)="walk.set(!walk())">+ {{ t('addWalk') }}</button>
        }
      </div>
    </div>
    <ui-state [error]="error()" [busy]="busy()" [notice]="notice()" />
    @if (can('billing')) {
      <div class="row">
        <label
          >{{ t('counter')
          }}<input [value]="room()" (input)="room.set($any($event.target).value)" /></label
        ><button (click)="audio.set(!audio()); beep()">{{ t(audio() ? 'mute' : 'sound') }}</button>
      </div>
      @if (walk()) {
        <section class="card col">
          <input
            [placeholder]="t('search')"
            [attr.aria-label]="t('search')"
            (input)="search($any($event.target).value)"
          />
          @for (p of patients(); track p.id) {
            <button [disabled]="!net.online() || busy()" (click)="arrive(p.id)">
              {{ p.full_name }} · {{ p.phone_e164 }}
            </button>
          }
          <a routerLink="/patients">{{ t('addPatient') }}</a>
        </section>
      }
    }
    <div class="grid">
      @for (s of states; track s) {
        <div class="col">
          <div class="between">
            <h2>{{ t(s) }}</h2>
            <span [class]="'chip ' + s">{{ group(s).length }}</span>
          </div>
          @for (q of group(s); track q.id) {
            <div class="card col">
              <div class="row">
                <b class="big">{{ q.ticket_number }}</b><a
                  [routerLink]="['/patients', q.patient_id]"
                  >{{ names()[q.patient_id] || t('patient') }}</a
                >
              </div>
              @if (q.counter) {
                <small>{{ q.counter }}</small>
              }
              @if (can('billing')) {
                @for (k of actions[s]; track k) {
                  <button
                    [disabled]="!net.online() || busy()"
                    [class.primary]="$first"
                    (click)="act(q, k)"
                  >
                    {{ t(k === 'done' ? 'finish' : k) }}
                  </button>
                }
              }
            </div>
          } @empty {
            <p class="card empty">{{ t('empty') }}</p>
          }
        </div>
      }
    </div>
  </section>`,
})
export class Queue extends Staff {
  states = ['waiting', 'called', 'in_visit', 'done']
  actions: Record<string, string[]> = {
    waiting: ['call'],
    called: ['start', 'skip'],
    in_visit: ['done'],
  }
  tickets = signal<Ticket[]>([])
  names = signal<Record<string, string>>({})
  patients = signal<Patient[]>([])
  walk = signal(false)
  audio = signal(false)
  room = signal(this.t('room'))
  timer = 0
  group = (s: string) => this.tickets().filter((x) => x.status === s)
  live = stream(
    this.cfg.apiBase + '/queue/stream',
    () => this.auth.token(),
    (rows) => this.show(rows as Ticket[]),
  )
  ngOnInit() {
    this.run(() => this.reload())
    const id = setInterval(() => {
      if (!this.live.connected()) void this.reload().catch(() => {})
    }, 15000)
    this.ref.onDestroy(() => {
      this.live.close()
      clearTimeout(this.timer)
      clearInterval(id)
    })
  }
  async reload() {
    this.show(await this.get<Ticket[]>('/queue/today'))
  }
  show(rows: Ticket[]) {
    this.tickets.set(rows)
    for (const q of rows)
      if (!this.names()[q.patient_id])
        this.get<Patient>('/patients/' + q.patient_id)
          .then((p) => this.names.update((old) => ({ ...old, [p.id]: p.full_name })))
          .catch(() => {})
  }
  search(v: string) {
    clearTimeout(this.timer)
    this.patients.set([])
    if (v.length >= 2)
      this.timer = window.setTimeout(
        () => this.run(async () => this.patients.set(await this.api.search<Patient[]>(v))),
        250,
      )
  }
  arrive(patientId: string) {
    this.run(async () => {
      await this.write('/queue/arrive', { patientId })
      this.walk.set(false)
      await this.reload()
    }, true)
  }
  beep() {
    if (this.audio()) chime()
  }
  act(q: Ticket, k: string) {
    this.run(async () => {
      await this.write(
        '/queue/' + q.id + '/' + k,
        k === 'call' ? { counter: this.room() } : undefined,
      )
      if (k === 'call') this.beep()
      await this.reload()
    }, true)
  }
}
function pairing(slug: string, value?: string) {
  return new Promise<string>((resolve, reject) => {
    const db = indexedDB.open('clinic-display', 1)
    db.onupgradeneeded = () => db.result.createObjectStore('devices')
    db.onerror = () => reject()
    db.onsuccess = () => {
      const tx = db.result.transaction('devices', 'readwrite'),
        s = tx.objectStore('devices')
      if (value) s.put(value, slug)
      const get = s.get(slug)
      get.onsuccess = () => resolve(get.result || '')
      tx.oncomplete = () => db.result.close()
      tx.onabort = () => reject()
    }
  })
}
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Lang],
  template: `<main class="tv col">
    <header class="between">
      <b>{{ name() }}</b><time dir="ltr">{{ l.clock(now()) }}</time
      ><ui-lang />
    </header>
    @if (!paired()) {
      <div class="col">
        <label>{{ t('token') }}<input type="password" #input /></label
        ><button (click)="connect(input.value)">{{ t('pair') }}</button>
      </div>
    } @else {
      <div class="stage">
        <div class="center">
          {{ t('current') }}<strong>{{ current()?.ticket_number || '—' }}</strong
          ><b>{{ current()?.counter }}</b>
        </div>
        <section class="col">
          <h2>{{ t('recent') }}</h2>
          @for (q of history(); track q.ticket_number) {
            <div class="between">
              <b>{{ q.ticket_number }}</b><span>{{ q.counter }}</span>
            </div>
          }
        </section>
      </div>
      <footer class="between">
        {{ t('pleaseWait') }}
        <div class="row">
          <button (click)="full()">{{ t('fullscreen') }}</button><button (click)="toggle()">
            {{ t(sound() ? 'mute' : 'sound') }}
          </button>
        </div>
      </footer>
    }
    @if (!connected()) {
      <small>{{ t('reconnect') }}</small>
    }
  </main>`,
  styles: `
    .tv {
      min-block-size: 100dvh;
      background: #0b2b29;
      color: white;
      padding: 4vw;
      gap: 24px;
      font-size: clamp(18px, 2.3vw, 34px);
    }
    .tv small {
      color: #b8d6d2;
    }
    .stage {
      flex: 1;
      display: flex;
      align-items: center;
      gap: 4vw;
    }
    .center {
      text-align: center;
      flex: 1.4;
      color: #b8d6d2;
      animation: drift 120s infinite alternate;
    }
    .center strong {
      display: block;
      font-size: 22vw;
      line-height: 1;
      color: white;
    }
    .center b {
      color: #7fd1c7;
      font-size: 5vw;
    }
    .stage section {
      flex: 1;
    }
    .stage section div {
      background: #1d4a46;
      border-radius: 16px;
      padding: 16px 28px;
    }
    .stage span {
      color: #b8d6d2;
    }
    .tv button {
      background: transparent;
      color: white;
    }
    .tv input {
      color: #12302f;
    }
    @keyframes drift {
      to {
        transform: translateY(8px);
      }
    }
    @media (max-width: 680px) {
      .stage {
        flex-direction: column;
        align-items: stretch;
      }
      .center strong {
        font-size: 38vw;
      }
    }
  `,
})
export class TV extends Staff {
  slug = this.route.snapshot.params['slug']
  name = signal('')
  now = signal(Date.now())
  current = signal<Ticket | null>(null)
  history = signal<Ticket[]>([])
  paired = signal(false)
  connected = signal(false)
  sound = signal(false)
  source?: EventSource
  wake?: WakeLockSentinel
  async ngOnInit() {
    const token = this.route.snapshot.queryParams['token']
    if (token) history.replaceState(null, '', location.pathname)
    const timer = setInterval(() => this.now.set(Date.now()), 15000)
    this.ref.onDestroy(() => {
      clearInterval(timer)
      this.source?.close()
      void this.wake?.release()
    })
    const c = await this.get<{ name: string; timezone: string }>('/public/clinics/' + this.slug)
    this.name.set(c.name)
    this.l.zone.set(c.timezone)
    const stored = token || (await pairing(this.slug).catch(() => ''))
    if (stored) await this.connect(stored)
    else this.connected.set(true)
  }
  async connect(token: string) {
    this.source?.close()
    this.paired.set(true)
    const source = (this.source = new EventSource(
      this.cfg.apiBase +
        '/public/clinics/' +
        this.slug +
        '/tv-stream?token=' +
        encodeURIComponent(token),
    ))
    source.onopen = () => {
      this.connected.set(true)
      void pairing(this.slug, token).catch(() => {})
    }
    source.onerror = () => {
      this.connected.set(false)
      if (source.readyState === EventSource.CLOSED) this.paired.set(false)
    }
    let last: Ticket[] = []
    source.onmessage = (e) => {
      const rows: Ticket[] = JSON.parse(e.data)
      const active =
        rows.find((q) => !last.some((x) => x.ticket_number === q.ticket_number)) || rows.at(-1)
      last = rows
      if (active && active.ticket_number !== this.current()?.ticket_number) {
        this.history.update((h) =>
          [...(this.current() ? [this.current()!] : []), ...h, ...rows]
            .filter(
              (q, i, a) =>
                q.ticket_number !== active.ticket_number &&
                a.findIndex((x) => x.ticket_number === q.ticket_number) === i,
            )
            .slice(0, 4),
        )
        if (this.sound()) chime()
      }
      this.current.set(active || null)
    }
  }
  toggle() {
    this.sound.update((x) => !x)
    if (this.sound()) chime()
  }
  async full() {
    await document.documentElement.requestFullscreen()
    this.wake = await navigator.wakeLock?.request('screen')
  }
}
