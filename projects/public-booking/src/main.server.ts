import { BootstrapContext, bootstrapApplication } from '@angular/platform-browser'
import { provideServerRendering, withRoutes, RenderMode } from '@angular/ssr'
import { Root, providers } from './root'
import defaults from './config.json'
export default (context: BootstrapContext) =>
  bootstrapApplication(
    Root,
    {
      providers: [
        ...providers({
          ...defaults,
          apiBase: (process.env['API_ORIGIN'] || 'http://127.0.0.1:3000') + '/v1',
          dashboardBase: process.env['DASHBOARD_BASE'] || defaults.dashboardBase,
          publicBase: process.env['PUBLIC_BASE'] || defaults.publicBase,
        }),
        provideServerRendering(withRoutes([{ path: '**', renderMode: RenderMode.Server }])),
      ],
    },
    context,
  )
