import { createServer, request as proxy } from 'node:http'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { join, extname } from 'node:path'

export async function serve({ login, clinicId } = {}) {
  const env = process.env,
    api = env.API_ORIGIN || 'http://127.0.0.1:3000'
  env.API_ORIGIN = api
  const runtime = {
    apiBase: '/v1',
    ownerBase: env.OWNER_APP_BASE_URL || 'http://localhost:4203',
    marketingBase: env.MARKETING_BASE || 'http://localhost:4202',
    contact: env.CONTACT_WHATSAPP || '',
    publicBase: env.PUBLIC_BASE || 'http://localhost:4201',
    dashboardBase: env.DASHBOARD_BASE || 'http://localhost:4200',
    clinicId: clinicId || env.CLINIC_ID || '',
    demoSlug: env.PUBLIC_SLUG || 'demo',
    demo: !!login,
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
    sentryDsn: env.WEB_SENTRY_DSN || '',
  }
  const telemetry = runtime.sentryDsn ? new URL(runtime.sentryDsn).origin : ''

  const servers = []
  for (const [name, origin, port] of [
    ['dashboard', runtime.dashboardBase, 4200],
    ['public-booking', runtime.publicBase, 4201],
    ['marketing', runtime.marketingBase, 4202],
    ['owner-console', runtime.ownerBase, 4203],
  ]) {
    const owner = name === 'owner-console',
      market = name === 'marketing',
      staff = owner || name === 'dashboard'
    const dir = join(process.cwd(), 'dist', name, 'browser')
    const reqHandler = staff
      ? null
      : (await import('../dist/' + name + '/server/server.mjs')).reqHandler
    const server = createServer(async (req, res) => {
      try {
        const u = new URL(req.url, origin),
          path = u.pathname
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self'" +
            (!staff && runtime.turnstileSiteKey
              ? ' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com'
              : '') +
            "; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob: " +
            (env.FILE_ORIGIN || '') +
            "; connect-src 'self' " +
            telemetry +
            ' ' +
            (env.FILE_ORIGIN || '') +
            "; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
        )
        if (origin.startsWith('https:'))
          res.setHeader('Strict-Transport-Security', 'max-age=31536000')
        function fail(status = 404) {
          res.statusCode = status
          res.end()
        }
        function json(v) {
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify(v))
        }
        if (
          req.headers.host !== new URL(origin).host &&
          !['127.0.0.1:4200', '127.0.0.1:4201'].includes(req.headers.host)
        )
          return fail(403)
        if (path === '/config.json') return json(runtime)
        if (path.startsWith('/v1/') || path === '/demo-session') {
          const demo = path === '/demo-session'
          if (
            owner !== path.startsWith('/v1/platform/') ||
            (market && !['/v1/public/plans', '/v1/public/demo-requests'].includes(path))
          )
            return fail(403)
          if (!staff && !path.startsWith('/v1/public/')) return fail(403)
          if (
            demo &&
            (!login ||
              req.method !== 'POST' ||
              req.headers.origin !== origin ||
              req.headers['x-requested-with'] !== 'Clinic')
          )
            return fail(403)
          if (req.headers.origin && req.headers.origin !== origin) return fail(403)
          const headers = { ...req.headers, host: new URL(api).host }
          if (!staff) delete headers.cookie
          if (demo) {
            headers['content-type'] = 'application/json'
            headers['content-length'] = Buffer.byteLength(login)
          }
          const target = proxy(
            new URL(demo ? '/v1/auth/login' : path + u.search, api),
            { headers, method: req.method },
            (up) => {
              res.writeHead(up.statusCode, up.headers)
              up.pipe(res)
              res.on('close', () => up.destroy())
            },
          )
          target.on('error', () => fail(502))
          if (demo) target.end(login)
          else req.pipe(target)
          return
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405)
        const logo = path.match(/^\/([a-zA-Z0-9_-]+)\/logo.webp$/)
        if (logo && name === 'public-booking') {
          const c = await fetch(api + '/v1/public/clinics/' + logo[1])
          if (!c.ok) return fail()
          const match = (await c.json()).logo_url?.match(/^data:image\/(webp|jpeg);base64,(.+)$/)
          if (!match) return fail()
          res.setHeader('Content-Type', 'image/' + match[1])
          return res.end(Buffer.from(match[2], 'base64'))
        }
        const manifest = path.match(/^\/([a-zA-Z0-9_-]+)\/manifest.webmanifest$/)
        if (manifest && name === 'public-booking') {
          const c = await fetch(api + '/v1/public/clinics/' + manifest[1])
          if (!c.ok) return fail()
          const data = await c.json()
          return json({
            name: data.name,
            short_name: data.name,
            start_url: '/' + manifest[1],
            display: 'standalone',
            theme_color: '#0f766e',
            icons: [{ src: data.logo_url || '/assets/clinic.svg', sizes: 'any' }],
          })
        }
        const file = join(dir, path)
        if (file.startsWith(dir) && existsSync(file) && statSync(file).isFile()) {
          const ext = extname(path)
          res.setHeader(
            'Content-Type',
            {
              '.js': 'text/javascript',
              '.css': 'text/css',
              '.json': 'application/json',
              '.html': 'text/html',
              '.svg': 'image/svg+xml',
              '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              '.woff2': 'font/woff2',
              '.woff': 'font/woff',
              '.webmanifest': 'application/manifest+json',
            }[ext] || 'application/octet-stream',
          )
          if (/-[\w]{8,}\./.test(path))
            res.setHeader('Cache-Control', 'public,max-age=31536000,immutable')
          return res.end(readFileSync(file))
        }
        if (staff) {
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          return res.end(readFileSync(join(dir, 'index.html')))
        }
        await reqHandler(req, res, () => fail())
      } catch {
        res.statusCode = 500
        res.end()
      }
    })
    await new Promise((resolve, reject) =>
      server.once('error', reject).listen(port, env.WEB_BIND || '127.0.0.1', resolve),
    )
    servers.push(server)
    console.log(origin)
  }
  return servers
}
if (import.meta.main) await serve()
