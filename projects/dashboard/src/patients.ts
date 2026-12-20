import { Component, ChangeDetectionStrategy, signal, inject } from '@angular/core'
import { RouterLink } from '@angular/router'
import { FormBuilder, ReactiveFormsModule } from '@angular/forms'
import { Staff, type Patient, type Doctor } from '../../shared-data/staff'
import { State } from '../../shared-ui/ui'
import { type Item } from '../../shared-data/common'
type Timeline = { id: string; kind: string; at: string }
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, State, ReactiveFormsModule],
  template: ` <section class="section">
    <ui-state [busy]="busy()" [notice]="notice()" [error]="error()" />
    @if (!id) {
      <header class="row filters">
        <h1>{{ t('patients') }}</h1>
        <input
          type="search"
          [attr.aria-label]="t('search')"
          [placeholder]="t('search')"
          (input)="search($any($event.target).value)"
        />
        <button class="primary" (click)="adding.set(!adding())">+ {{ t('addPatient') }}</button>
      </header>
      @if (!adding()) {
        <div class="card flush scroll">
          <table>
            <thead>
              <tr>
                <th>{{ t('name') }}</th>
                <th>{{ t('phone') }}</th>
                <th>{{ t('birth') }}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              @for (p of rows(); track p.id) {
                <tr>
                  <td>
                    <a [routerLink]="['/patients', p.id]"
                      ><b>{{ p.full_name }}</b></a
                    >
                  </td>
                  <td>
                    <bdi>{{ p.phone_e164 }}</bdi>
                  </td>
                  <td>{{ p.birth_date ? l.fmt(p.birth_date, { dateStyle: 'medium' }) : '—' }}</td>
                  <td>
                    <a routerLink="/calendar" [queryParams]="{ patient: p.id }">{{
                      t('bookNow')
                    }}</a>
                  </td>
                </tr>
              }
            </tbody>
          </table>
          @if (!rows().length && !busy()) {
            <p class="empty">{{ t('empty') }}</p>
          }
        </div>
        @if (more()) {
          <button (click)="load(true)">{{ t('nextPage') }}</button>
        }
      }
    }
    @if (person(); as p) {
      <a routerLink="/patients">{{ t('patients') }} / {{ p.full_name }}</a>
      <div class="card row">
        <span class="avatar">{{ p.full_name[0] }}</span>
        <div class="grow">
          <h1>{{ p.full_name }}</h1>
          <small dir="ltr">{{ p.phone_e164 }}</small>
        </div>
        <a class="btn" routerLink="/calendar" [queryParams]="{ patient: id }">{{ t('bookNow') }}</a>
        @if (can('clinical')) {
          <button class="primary" (click)="newVisit.set(!newVisit())">{{ t('newVisit') }}</button>
        }
        @if (can('billing')) {
          <a class="btn" routerLink="/billing/invoices/new" [queryParams]="{ patient: id }">{{
            t('newInvoice')
          }}</a>
        }
      </div>
      @if (newVisit()) {
        <div class="card row">
          <select #doc [attr.aria-label]="t('doctor')">
            @for (d of doctors(); track d.id) {
              <option [value]="d.id">{{ d.display_name }}</option>
            }</select
          ><button class="primary" [disabled]="!net.online() || busy()" (click)="start(doc.value)">
            {{ t('start') }}
          </button>
        </div>
      }
      <nav class="tabs">
        @for (tab of tabs; track tab) {
          <button [class.on]="active() === tab" (click)="change(tab)">{{ t(tab) }}</button>
        }
      </nav>
    }
    @if ((id && active() === 'overview' && person()) || adding()) {
      <form [formGroup]="form" (ngSubmit)="save()" class="card col">
        <h2>{{ t(id ? 'overview' : 'addPatient') }}</h2>
        <div class="fields">
          <label>{{ t('name') }}<input formControlName="full_name" /></label
          ><label
            >{{ t('phone')
            }}<input type="tel" formControlName="phone_e164" (input)="checkDuplicates()" /></label
          ><label>{{ t('birth') }}<input type="date" formControlName="birth_date" /></label>
        </div>
        <label>{{ t('address') }}<input formControlName="address" /></label
        ><label>{{ t('notes') }}<textarea formControlName="notes_admin"></textarea></label>
        @if (matches().length) {
          <div class="alert col">
            {{ t('duplicate') }}
            @for (q of matches(); track q.id) {
              <a [routerLink]="['/patients', q.id]">{{ q.full_name }} · {{ q.phone_e164 }}</a>
            }
          </div>
        }
        <div>
          <button class="primary" [disabled]="!net.online() || busy()">{{ t('save') }}</button>
        </div>
      </form>
    }
    @if (id && active() !== 'overview') {
      <div class="card col">
        @if (active() === 'attachments') {
          @if (preview()) {
            <img
              [src]="preview()"
              [alt]="t('attachments')"
              style="max-inline-size:100%;max-block-size:60vh;object-fit:contain"
            />
          }
          <label
            >{{ t('upload')
            }}<input
              type="file"
              [disabled]="!net.online()"
              accept="application/pdf,image/png,image/jpeg,image/webp"
              (change)="upload($event)"
          /></label>
          @if (progress()) {
            <progress [value]="progress()" max="100"></progress>
          }
          <button (click)="change('attachments')">{{ t('retry') }}</button>
          @for (f of files(); track f.id) {
            <button [disabled]="f['scan_status'] !== 'clean'" (click)="open(f.id, str(f['mime']))">
              {{ f['filename'] }} ·
              {{ t(f['scan_status'] === 'queued' ? 'scanning' : str(f['scan_status'])) }}
            </button>
          } @empty {
            <p class="empty">{{ t('empty') }}</p>
          }
        } @else if (active() === 'invoices') {
          @for (i of bills(); track i.id) {
            <a class="between line" [routerLink]="['/billing/invoices', i.id]"
              ><b>{{ i.number || t('draft') }}</b
              >{{ l.money(i.total_cents) }} · {{ t(i.status) }}</a
            >
          } @empty {
            <p>{{ t('empty') }}</p>
          }
        } @else {
          @for (x of timeline(); track x.id) {
            <a
              class="line between"
              [routerLink]="['/visits', x.id]"
              [queryParams]="x.kind === 'prescription' ? { rx: 1 } : {}"
              ><b>{{ t(x.kind) }}</b
              >{{ l.fmt(x.at, { dateStyle: 'long' }) }}</a
            >
          } @empty {
            <p>{{ t('empty') }}</p>
          }
        }
      </div>
    }
  </section>`,
})
export class Patients extends Staff {
  form = inject(FormBuilder).nonNullable.group({
    full_name: '',
    phone_e164: '',
    birth_date: '',
    address: '',
    notes_admin: '',
  })
  tabs = [
    'overview',
    ...(this.can('clinical') ? ['visits', 'prescriptions', 'attachments'] : []),
    ...(this.can('billing') ? ['invoices'] : []),
  ]
  active = signal('overview')
  adding = signal(false)
  newVisit = signal(false)
  person = signal<Patient | null>(null)
  rows = signal<Patient[]>([])
  matches = signal<Patient[]>([])
  doctors = signal<Doctor[]>([])
  timeline = signal<Timeline[]>([])
  bills = signal<{ id: string; number: number; total_cents: number; status: string }[]>([])
  files = signal<Item[]>([])
  progress = signal(0)
  more = signal(false)
  timer = 0
  term = ''
  seq = 0
  str = String
  ngOnInit() {
    this.ref.onDestroy(() => clearTimeout(this.timer))
    if (!this.id) {
      this.load()
      return
    }
    this.run(async () => {
      const p = await this.get<Patient>('/patients/' + this.id)
      this.person.set(p)
      this.form.patchValue({
        ...p,
        birth_date: p.birth_date?.slice(0, 10) || '',
        address: p.address || '',
        notes_admin: p.notes_admin || '',
      })
      if (this.can('clinical')) this.doctors.set(await this.dir.doctors())
    })
  }
  search(v: string) {
    this.term = v
    clearTimeout(this.timer)
    this.timer = window.setTimeout(() => {
      if (v.length !== 1) this.load()
    }, 300)
  }
  async load(more = false) {
    const seq = ++this.seq
    this.busy.set(true)
    try {
      const data = await this.api.search<Patient[]>(this.term, more ? this.rows().at(-1)?.id : '')
      if (seq !== this.seq) return
      this.rows.set(more ? [...this.rows(), ...data] : data)
      this.more.set(data.length === 30)
    } catch (e) {
      this.fail(e)
    } finally {
      if (seq === this.seq) this.busy.set(false)
    }
  }
  checkDuplicates() {
    if (this.id) return
    clearTimeout(this.timer)
    this.timer = window.setTimeout(async () => {
      const v = this.form.controls.phone_e164.value
      this.matches.set(v.length > 8 ? await this.api.search<Patient[]>(v).catch(() => []) : [])
    }, 350)
  }
  save() {
    this.run(async () => {
      const data = this.form.getRawValue()
      if (!data.full_name || !data.phone_e164) throw Error('required')
      const r = await this.write<Patient>(
        '/patients' + (this.id ? '/' + this.id : ''),
        { ...data, address: data.address || undefined, birth_date: data.birth_date || undefined },
        this.id ? 'PATCH' : 'POST',
      )
      if (!this.id) await this.go('/patients/' + r.id)
      else this.person.update((p) => ({ ...p!, ...data }))
    }, true)
  }
  start(doctor_id: string) {
    this.run(async () => {
      const v = await this.write('/visits', { doctor_id, patient_id: this.id })
      await this.go('/visits/' + v.id)
    })
  }
  change(tab: string) {
    if (this.busy()) return
    this.active.set(tab)
    this.timeline.set([])
    this.run(async () => {
      if (tab === 'attachments')
        return this.files.set(await this.get('/patients/' + this.id + '/attachments'))
      if (tab === 'invoices') {
        const data =
          await this.get<(ReturnType<typeof this.bills>[number] & { patient_id: string })[]>(
            '/invoices?limit=100',
          )
        this.bills.set(data.filter((x) => x.patient_id === this.id))
        return
      }
      if (tab !== 'overview')
        this.timeline.set(
          (await this.get<Timeline[]>('/patients/' + this.id + '/timeline')).filter(
            (x) => x.kind + 's' === tab,
          ),
        )
    })
  }
  async followScan(base: string, id: string) {
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 2000))
      if (this.ref.destroyed || this.active() !== 'attachments') return
      const files = await this.get<Item[]>(base)
      this.files.set(files)
      if (files.find((f) => f.id === id)?.['scan_status'] !== 'queued') return
    }
  }
  upload(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0]
    if (!file) return
    this.run(async () => {
      if (file.size > 10485760) throw Error('INVALID_REQUEST')
      const base = '/patients/' + this.id + '/attachments',
        r = await this.write<{ id: string; url: string; headers: Record<string, string> }>(base, {
          filename: file.name,
          mime: file.type,
          size_bytes: file.size,
        })
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest()
        xhr.open('PUT', r.url)
        for (const [k, v] of Object.entries(r.headers)) xhr.setRequestHeader(k, v)
        xhr.upload.onprogress = (x) => this.progress.set(Math.round((x.loaded / file.size) * 100))
        xhr.onload = () => (xhr.status < 300 ? resolve() : reject(Error('NETWORK')))
        xhr.onerror = () => reject(Error('NETWORK'))
        xhr.send(file)
      })
      await this.write(base + '/' + r.id + '/confirm')
      this.files.set(await this.get(base))
      this.progress.set(0)
      void this.followScan(base, r.id).catch((e) => this.fail(e))
    }, true)
  }
  preview = signal('')
  open(id: string, mime: string) {
    this.run(async () => {
      const file = await this.get<{ url: string }>('/patients/' + this.id + '/attachments/' + id)
      if (mime.startsWith('image/')) this.preview.set(file.url)
      else window.open(file.url, '_blank', 'noopener,noreferrer')
    })
  }
}
