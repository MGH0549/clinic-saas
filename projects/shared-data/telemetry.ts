import { ErrorHandler, Injectable } from '@angular/core'

// Only fixed event categories and timings cross this boundary. Never serialize
// exceptions, URLs, patient identifiers, request bodies or form contents.
let report = (kind: 'render' | 'promise' | 'startup' | 'load', _ms?: number) => {
  console.error('Clinic UI', kind)
}
export function observe(dsn: string, publicPage = false) {
  if (!dsn) return
  let target: URL
  try {
    target = new URL(dsn)
  } catch {
    return
  }
  if (target.protocol !== 'https:' || !/^\/[0-9]+$/.test(target.pathname) || !target.username)
    return
  const endpoint =
    target.origin +
    '/api' +
    target.pathname +
    '/envelope/?sentry_version=7&sentry_key=' +
    encodeURIComponent(target.username)
  let remaining = 10
  report = (kind, ms) => {
    if (remaining-- <= 0) return
    const id = crypto.randomUUID().replaceAll('-', ''),
      timestamp = Date.now() / 1000
    const event =
      ms === undefined
        ? { message: 'Clinic UI ' + kind, level: 'error' }
        : {
            type: 'transaction',
            transaction: 'public page load',
            start_timestamp: timestamp - ms / 1000,
            contexts: { trace: { op: 'pageload', trace_id: id, span_id: id.slice(0, 16) } },
            spans: [],
          }
    const body = [
      { event_id: id },
      { type: ms === undefined ? 'event' : 'transaction' },
      { ...event, timestamp, platform: 'javascript', event_id: id },
    ]
      .map((x) => JSON.stringify(x))
      .join('\n')
    void fetch(endpoint, {
      method: 'POST',
      body,
      referrerPolicy: 'no-referrer',
      credentials: 'omit',
      keepalive: true,
    }).catch(() => {})
  }
  window.addEventListener('unhandledrejection', () => report('promise'))
  window.addEventListener('error', () => report('startup'))
  if (publicPage)
    requestAnimationFrame(() =>
      requestAnimationFrame(() => report('load', Math.round(performance.now()))),
    )
}
@Injectable()
export class SafeErrors implements ErrorHandler {
  handleError() {
    report('render')
  }
}
