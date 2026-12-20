import { inject, signal, Injectable } from '@angular/core'
import { Router, ActivatedRoute } from '@angular/router'
import { Screen, Api, type Item } from './common'
import { Auth } from './auth'
export type Doctor = {
  id: string
  user_id: string
  display_name: string
  specialty: string
  photo_url: string
  slot_minutes: number
  buffer_minutes: number
  active: boolean
}
export type Service = {
  id: string
  name_ar: string
  name_en: string
  duration_minutes: number
  price_cents: number
  doctor_ids: string[]
  active: boolean
}
export type Appointment = {
  id: string
  doctor_id: string
  service_id: string
  patient_id: string
  full_name: string
  phone_e164: string
  starts_at: string
  ends_at: string
  source: string
  status: string
  reason: string
}
export type Patient = {
  id: string
  full_name: string
  phone_e164: string
  birth_date: string
  address: string
  notes_admin: string
}
@Injectable({ providedIn: 'root' })
export class Directory {
  api = inject(Api)
  auth = inject(Auth)
  async doctors() {
    const data = await this.api.get<Doctor[]>('/doctors?limit=100')
    const me = this.auth.me()
    return data.filter((x) => me?.role !== 'doctor' || me.user_id === x.user_id)
  }
  services() {
    return this.api.get<Service[]>('/services?limit=100')
  }
}
export abstract class Staff extends Screen {
  auth = inject(Auth)
  dir = inject(Directory)
  router = inject(Router)
  route = inject(ActivatedRoute)
  id = this.route.snapshot.params['id'] as string
  today = this.l.today()
  can = this.auth.can
  me = this.auth.me
  clinic = this.auth.clinic
  go = (path: string) => this.router.navigateByUrl(path)
  serviceName = (s?: Service) => (s ? (this.l.lang() === 'ar' ? s.name_ar : s.name_en) : '')
  write<T = Item>(path: string, body?: unknown, method = 'POST', key?: string) {
    if (!this.net.online()) throw Error('NETWORK')
    return this.api.request<T>(method, path, body, key)
  }
  ask = (message = 'sure') => window.confirm(this.t(message))
  print = () => window.print()
  async copy(value: string) {
    await navigator.clipboard.writeText(value)
    this.notice.set('saved')
    setTimeout(() => this.notice.set(''), 2000)
  }
}
export function stream(url: string, token: () => string, receive: (rows: Item[]) => void) {
  const connected = signal(false)
  let stop = false,
    delay = 1000,
    timer = 0
  const abort = new AbortController()
  async function connect() {
    try {
      const res = await fetch(url, {
        signal: abort.signal,
        headers: token() ? { Authorization: 'Bearer ' + token() } : {},
      })
      if (!res.ok || !res.body) throw Error()
      connected.set(true)
      delay = 1000
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ''
      while (!stop) {
        const chunk = await reader.read()
        if (chunk.done) break
        buffer += chunk.value
        const events = buffer.split('\n\n')
        buffer = events.pop() || ''
        for (const event of events) {
          const data = event.split('\n').find((x) => x.startsWith('data: '))
          if (data) receive(JSON.parse(data.slice(6)))
        }
      }
    } catch {
    } finally {
      connected.set(false)
      if (!stop) {
        timer = window.setTimeout(connect, delay)
        delay = Math.min(delay * 2, 30000)
      }
    }
  }
  void connect()
  return {
    connected,
    close: () => {
      stop = true
      abort.abort()
      clearTimeout(timer)
    },
  }
}
export function chime() {
  const c = new AudioContext(),
    o = c.createOscillator(),
    g = c.createGain()
  o.connect(g)
  g.connect(c.destination)
  o.frequency.value = 660
  g.gain.setValueAtTime(0.09, c.currentTime)
  g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.6)
  o.start()
  o.stop(c.currentTime + 0.7)
  o.onended = () => c.close()
}
