import { inject } from '@angular/core'
import type { HttpInterceptorFn } from '@angular/common/http'
import { from, switchMap } from 'rxjs'
import { config, Language } from '../../shared-data/common'

declare global {
  interface Window {
    turnstile?: Turnstile
  }
}
interface Turnstile {
  render(host: HTMLElement, options: Record<string, unknown>): string
  remove(id: string): void
}
let loading: Promise<Turnstile> | undefined
function load() {
  if (!loading)
    loading = new Promise<Turnstile>((resolve, reject) => {
      const tag = document.createElement('script')
      tag.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      tag.async = true
      const timeout = setTimeout(() => tag.onerror?.(new Event('error')), 15000)
      tag.onload = () => {
        clearTimeout(timeout)
        if (window.turnstile) resolve(window.turnstile)
        else {
          loading = undefined
          reject(Error('BOT_CHECK'))
        }
      }
      tag.onerror = () => {
        clearTimeout(timeout)
        loading = undefined
        tag.remove()
        reject(Error('BOT_CHECK'))
      }
      document.head.append(tag)
    })
  return loading
}
async function verify(sitekey: string, language: string, title: string) {
  const api = await load(),
    dialog = document.createElement('dialog'),
    host = document.createElement('div')
  dialog.setAttribute('aria-label', title)
  dialog.append(host)
  document.body.append(dialog)
  let id = '',
    timer = 0
  try {
    dialog.showModal()
    return await new Promise<string>((resolve, reject) => {
      const fail = () => reject(Error('BOT_CHECK'))
      dialog.oncancel = fail
      timer = window.setTimeout(fail, 120000)
      id = api.render(host, {
        sitekey,
        language,
        size: 'compact',
        callback: resolve,
        'error-callback': fail,
        'expired-callback': fail,
      })
    })
  } finally {
    clearTimeout(timer)
    dialog.remove()
    if (id) api.remove(id)
  }
}
export const challenge: HttpInterceptorFn = (req, next) => {
  const cfg = inject(config),
    l = inject(Language)
  if (
    !cfg.turnstileSiteKey ||
    req.method !== 'POST' ||
    !req.url.startsWith(cfg.apiBase + '/public/clinics/')
  )
    return next(req)
  return from(verify(cfg.turnstileSiteKey, l.lang(), l.t('verifyHuman'))).pipe(
    switchMap((token) => next(req.clone({ setHeaders: { 'X-Turnstile-Token': token } }))),
  )
}
