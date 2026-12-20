import { observe } from '../../shared-data/telemetry'
import { bootstrapApplication } from '@angular/platform-browser'
import { Root, providers } from './root'
fetch('/config.json', { cache: 'no-store' })
  .then((r) => r.json())
  .then((value) => {
    observe(value.sentryDsn, true)
    return value
  })
  .then((value) => bootstrapApplication(Root, { providers: providers(value) }))
