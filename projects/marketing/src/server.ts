import { createHash } from 'node:crypto'
import {
  AngularNodeAppEngine,
  createNodeRequestHandler,
  writeResponseToNodeResponse,
} from '@angular/ssr/node'
const engine = new AngularNodeAppEngine({
  allowedHosts: [
    'localhost',
    '127.0.0.1',
    new URL(process.env['MARKETING_BASE'] || 'http://localhost').hostname,
  ],
})
export const reqHandler = createNodeRequestHandler(async (req, res, next) => {
  const response = await engine.handle(req)
  if (!response) return next()
  if (!response.headers.get('content-type')?.includes('text/html'))
    return writeResponseToNodeResponse(response, res)
  const html = await response.text()
  // Only authorize Angular's bundled event replay and its bootstrap call.
  const scripts = html.matchAll(
    /<script type="text\/javascript" id="ng-event-dispatch-contract">([\s\S]*?)<\/script>|<script>(window\.__jsaction_bootstrap\([^<]*)<\/script>/g,
  )
  const hashes = Array.from(
    scripts,
    (m) =>
      "'sha256-" +
      createHash('sha256')
        .update(m[1] || m[2])
        .digest('base64') +
      "'",
  )
  const policy = res.getHeader('Content-Security-Policy')
  if (typeof policy === 'string')
    res.setHeader(
      'Content-Security-Policy',
      policy.replace("script-src 'self'", "script-src 'self' " + hashes.join(' ')),
    )
  await writeResponseToNodeResponse(
    new Response(html, { headers: response.headers, status: response.status }),
    res,
  )
})
