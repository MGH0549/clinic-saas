import { Component, ChangeDetectionStrategy, signal, inject } from '@angular/core'
import { ReactiveFormsModule, FormBuilder } from '@angular/forms'
import { RouterLink } from '@angular/router'
import { Staff, type Patient } from '../../shared-data/staff'
import { State } from '../../shared-ui/ui'
type Drug = {
  medication_name: string
  dose: string
  frequency: string
  duration: string
  instructions?: string
}
type RecordData = {
  patient_id: string
  doctor_id: string
  started_at: string
  ended_at?: string
  diagnosis: string
  vitals: Record<string, string>
  form_data: {
    draft?: string
    fields?: { name: string; label: string; type: string; options?: string[] }[]
    values?: Record<string, string>
  }
  notes: { id: string; body: string }[]
}
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [State, ReactiveFormsModule, RouterLink],
  template: ` <ui-state [error]="error()" [notice]="notice()" [busy]="busy()" />
    @if (patient(); as p) {
      <div class="section noprint">
        <div class="between">
          <h1>
            <a [routerLink]="['/patients', p.id]">{{ p.full_name }}</a> ·
            {{ t(rx ? 'prescription' : 'visit') }}
          </h1>
          <small>{{ stamp() }}</small>
        </div>
        @if (!rx) {
          <section class="card col history" [formGroup]="historyForm">
            @if (
              historyForm.controls.allergies.value || historyForm.controls.chronic_conditions.value
            ) {
              <div class="alert">
                <b>{{ t('allergies') }}</b>
                {{ historyForm.controls.allergies.value || t('notRecorded') }}<br /><b>{{
                  t('chronic')
                }}</b>
                {{ historyForm.controls.chronic_conditions.value || t('notRecorded') }}
              </div>
            }
            <details>
              <summary>{{ t('medicalHistory') }}</summary>
              <div class="fields">
                <label>{{ t('allergies') }}<input formControlName="allergies" /></label
                ><label>{{ t('chronic') }}<input formControlName="chronic_conditions" /></label>
              </div>
              <button
                [disabled]="busy() || !net.online() || !historyForm.dirty"
                (click)="saveHistory()"
              >
                {{ t('save') }}
              </button>
            </details>
            @if (previous(); as last) {
              <div>
                <b>{{ t('lastVisit') }} {{ l.fmt(last.started_at) }}</b>
                <p>{{ last.diagnosis || t('notRecorded') }}</p>
              </div>
            }
          </section>
          <form class="col" [formGroup]="form">
            <fieldset class="card col" [disabled]="!!visit()?.ended_at">
              <h2>{{ t('vitals') }}</h2>
              <div class="fields">
                @for (k of vitals; track k) {
                  <label>{{ t(k) }}<input dir="ltr" [formControlName]="k" /></label>
                }
              </div>
              <h2>{{ t('clinicalNotes') }}</h2>
              <label>{{ t('diagnosis') }}<input formControlName="diagnosis" /></label
              ><label>{{ t('notes') }}<textarea formControlName="draft"></textarea></label>
              @for (f of visit()?.form_data?.fields; track f.name) {
                <label
                  >{{ f.label }}
                  @if (f.type === 'select') {
                    <select
                      [value]="values[f.name]"
                      (change)="form.markAsDirty(); values[f.name] = $any($event.target).value"
                    >
                      @for (o of f.options; track o) {
                        <option>{{ o }}</option>
                      }
                    </select>
                  } @else {
                    <input
                      [type]="['date', 'number', 'checkbox'].includes(f.type) ? f.type : 'text'"
                      [value]="values[f.name] || ''"
                      [checked]="values[f.name] === 'true'"
                      (change)="
                        form.markAsDirty();
                        values[f.name] =
                          f.type === 'checkbox'
                            ? '' + $any($event.target).checked
                            : $any($event.target).value
                      "
                    />
                  }
                </label>
              }
              <div class="row">
                <button type="button" [disabled]="busy() || !net.online()" (click)="save()">
                  {{ t('save') }}</button><button
                  type="button"
                  [disabled]="busy() || !net.online()"
                  (click)="lock()"
                >
                  {{ t('lock') }}
                </button>
              </div>
            </fieldset>
          </form>
          @for (n of visit()?.notes; track n.id) {
            <article class="card">{{ n.body }}</article>
          }
        }
        <section class="card col">
          <div class="between">
            <h2>{{ t('prescription') }}</h2>
            @if (!rx) {
              <button (click)="repeat()">{{ t('repeat') }}</button>
            }
          </div>
          @for (line of drugs.controls; track line) {
            <div class="fields" [formGroup]="line">
              @for (k of keys; track k) {
                <label>{{ t(k) }}<input [formControlName]="k" [readonly]="!!rx" /></label>
              }
              @if (!rx) {
                <button class="link danger" (click)="drugs.removeAt($index)">
                  {{ t('delete') }}
                </button>
              }
            </div>
          }
          <div class="row">
            @if (!rx) {
              <button (click)="add()">+ {{ t('addDrug') }}</button
              ><button [disabled]="busy() || !net.online()" (click)="prescribe()">
                {{ t('save') }}
              </button>
            }
            <button (click)="print()">{{ t('print') }}</button>
            @if (!rx && !visit()?.ended_at) {
              <button class="primary" [disabled]="busy() || !net.online()" (click)="save(true)">
                {{ t('saveVisit') }}
              </button>
            }
          </div>
        </section>
      </div>
      <section
        class="paper"
        [class.rx]="!clinic()?.settings?.['rxThermal']"
        [class.receipt]="clinic()?.settings?.['rxThermal']"
      >
        @if (clinic()?.logo_url) {
          <img [src]="clinic()?.logo_url" alt="" />
        }
        <h1>{{ clinic()?.name }}</h1>
        <p>{{ doctor() }} · {{ l.fmt(today) }}</p>
        <h2>{{ p.full_name }}</h2>
        @for (d of drugs.getRawValue(); track $index) {
          <div class="line">
            <b>{{ d.medication_name }} · {{ d.dose }}</b>
            <p>{{ d.frequency }} · {{ d.duration }} · {{ d.instructions }}</p>
          </div>
        }
        <p>{{ clinic()?.address }} · {{ clinic()?.phone }}</p>
      </section>
    }`,
})
export class Visit extends Staff {
  rx = this.route.snapshot.queryParams['rx']
  patient = signal<Patient | null>(null)
  doctor = signal('')
  visit = signal<RecordData | null>(null)
  vitals = ['weight', 'height', 'pressure', 'temperature'] as const
  fb = inject(FormBuilder).nonNullable
  historyForm = this.fb.group({ allergies: '', chronic_conditions: '' })
  previous = signal<{ started_at: string; diagnosis: string } | null>(null)
  saveHistory() {
    this.run(async () => {
      const values = this.historyForm.getRawValue()
      await this.write('/patients/' + this.patient()!.id + '/history', values, 'PATCH')
      if (JSON.stringify(values) === JSON.stringify(this.historyForm.value))
        this.historyForm.markAsPristine()
    }, true)
  }
  form = this.fb.group({
    weight: '',
    height: '',
    pressure: '',
    temperature: '',
    diagnosis: '',
    draft: '',
  })
  values: Record<string, string> = {}
  stamp = signal('')
  keys = ['medication_name', 'dose', 'frequency', 'duration', 'instructions']
  drug = (d?: Drug) =>
    this.fb.group({
      medication_name: d?.medication_name || '',
      dose: d?.dose || '',
      frequency: d?.frequency || '',
      duration: d?.duration || '',
      instructions: d?.instructions || '',
    })
  drugs = this.fb.array([this.drug()])
  add() {
    this.drugs.push(this.drug())
  }
  ngOnInit() {
    this.run(async () => {
      const v = await this.get<RecordData & { items: Drug[] }>(
        (this.rx ? '/prescriptions/' : '/visits/') + this.id,
      )
      this.visit.set(v)
      this.patient.set(await this.get('/patients/' + v.patient_id))
      this.doctor.set(
        (await this.dir.doctors()).find((d) => d.id === v.doctor_id)?.display_name || '',
      )
      if (this.rx) {
        this.drugs.clear()
        v.items.forEach((d) => this.drugs.push(this.drug(d)))
        return
      }
      const base = '/patients/' + v.patient_id
      const [history, timeline] = await Promise.all([
        this.get<{ allergies: string; chronic_conditions: string }>(base + '/history'),
        this.get<{ id: string; at: string; kind: string }[]>(base + '/timeline'),
      ])
      this.historyForm.reset(history)
      const last = timeline.find(
        (x) =>
          x.kind === 'visit' && x.id !== this.id && Date.parse(x.at) < Date.parse(v.started_at),
      )
      if (last) this.previous.set(await this.get('/visits/' + last.id))
      this.values = v.form_data?.values || {}
      this.form.patchValue({
        ...v.vitals,
        diagnosis: v.diagnosis || '',
        draft: v.form_data?.draft || '',
      })
      const timer = setInterval(() => {
        if (this.form.dirty && !this.busy() && this.net.online() && !this.visit()?.ended_at)
          this.save()
      }, 10000)
      this.ref.onDestroy(() => clearInterval(timer))
    })
  }
  async persist(end = false) {
    const { diagnosis, draft, ...vitals } = this.form.getRawValue()
    const snapshot = JSON.stringify([this.form.value, this.values])
    const row = await this.write<RecordData>(
      '/visits/' + this.id,
      {
        diagnosis,
        vitals,
        form_data: { ...this.visit()?.form_data, draft, values: this.values },
        ended_at: end ? new Date().toISOString() : undefined,
      },
      'PATCH',
    )
    this.visit.update((v) => ({ ...v!, ...row }))
    if (snapshot === JSON.stringify([this.form.value, this.values])) this.form.markAsPristine()
    this.stamp.set(this.t('saved') + ' · ' + this.l.clock(Date.now()))
  }
  save(end = false) {
    this.run(async () => {
      if (end && this.form.value.draft) await this.note()
      await this.persist(end)
    }, true)
  }
  async note() {
    const body = this.form.controls.draft.value
    if (!body.trim()) throw Error('required')
    const n = await this.write<{ id: string; body: string }>('/visits/' + this.id + '/notes', {
      body,
    })
    this.visit.update((v) => ({ ...v!, notes: [...v!.notes, n] }))
    this.form.controls.draft.setValue('')
  }
  lock() {
    this.run(async () => {
      await this.note()
      await this.persist()
    }, true)
  }
  repeat() {
    this.run(async () => {
      const last = (
        await this.get<{ id: string; kind: string }[]>(
          '/patients/' + this.patient()?.id + '/timeline',
        )
      ).find((x) => x.kind === 'prescription')
      if (!last) throw Error('empty')
      const p = await this.get<{ items: Drug[] }>('/prescriptions/' + last.id)
      this.drugs.clear()
      p.items.forEach((d) => this.drugs.push(this.drug(d)))
    })
  }
  prescribe() {
    this.run(async () => {
      const items = this.drugs
        .getRawValue()
        .map((x) => ({ ...x, instructions: x.instructions || undefined }))
      await this.write('/prescriptions', { visit_id: this.id, items })
    }, true)
  }
}
