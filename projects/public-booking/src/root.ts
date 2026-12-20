import { challenge } from './challenge'
import { Component, ChangeDetectionStrategy } from '@angular/core'
import { provideRouter, RouterOutlet } from '@angular/router'
import { provideHttpClient, withInterceptors } from '@angular/common/http'
import { provideClientHydration, withNoHttpTransferCache } from '@angular/platform-browser'
import { setup, config, errors, type Config } from '../../shared-data/common'
@Component({
  selector: 'clinic-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet],
  template: '<router-outlet/>',
})
export class Root {}
const booking = () => import('./booking').then((x) => x.Booking)
export const providers = (v: Config) => [
  ...setup(),
  { provide: config, useValue: v },
  provideClientHydration(withNoHttpTransferCache()),
  provideHttpClient(withInterceptors([challenge, errors])),
  provideRouter([
    {
      path: '',
      pathMatch: 'full',
      loadComponent: () => import('./landing').then((x) => x.Landing),
    },
    ...[
      'a/:token',
      'o/:token',
      'appointments/:token',
      'waitlist-offers/:token',
      ':slug/book',
      ':slug',
      '**',
    ].map((path) => ({ path, loadComponent: booking })),
  ]),
]
