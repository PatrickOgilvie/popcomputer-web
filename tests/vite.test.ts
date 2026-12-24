/**
 * The Worker under Vite's dev server.
 *
 * Cloudflare's Vite plugin runs the Worker in Vite's module runner, behind an
 * entry that accepts the hot updates of the Worker's modules. These tests run
 * a small application the same way, in Vite's own module runner behind such
 * an entry, and edit its files as a developer would while `bun run dev` runs.
 */

import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import type { IncomingMessage, OutgoingHttpHeader, OutgoingHttpHeaders, ServerResponse } from 'node:http'
import { createServer, createServerModuleRunner, resolveConfig, type ViteDevServer } from 'vite'
import type { ModuleRunner } from 'vite/module-runner'
import { createTemplate, vite as viteHelpers } from '../src/helpers.js'
import { RENDER_MODE_HEADER } from '../src/types.js'
import { reloadWorkerModules } from '../src/vite.js'

declare global {
  // The modules that ran, in order, and the entry's hot updates.
  var viteFixtureLoads: Array<string>
}

const src = `${import.meta.dir}/../src`
/** Inside the repository, so the application's imports find its node_modules. Each test writes it afresh. */
const directory = `${import.meta.dir}/.generated/vite`

// The routes import their actions before the app, as the template's do.
const routesWith = (...registrations: ReadonlyArray<string>) => `
import { Effect } from 'effect'
import { greeting } from './greeting'
import { routes } from './app'

globalThis.viteFixtureLoads.push('routes')
routes${registrations.map((registration) => `\n  ${registration}`).join('')}
`

const hello = `.get('/hello', Effect.sync(() => new Response(greeting)))`
const bye = `.get('/bye', Effect.sync(() => new Response('bye')))`

const application = {
  'app.ts': `
import { Hono } from 'hono'
import { setupWeb } from '${src}/index.ts'

globalThis.viteFixtureLoads.push('app')
export const { app, routes } = setupWeb(new Hono(), { version: '1', render: (page) => JSON.stringify(page) })
`,
  // A module only the routes import, as an action is.
  'greeting.ts': `export const greeting = 'hello'\n`,
  'routes.ts': routesWith(hello),
  'worker.ts': `
import { app } from './app'
import './routes'

export default { fetch: app.fetch }
`,
  // The Cloudflare plugin's Worker entry, which imports the Worker's main
  // module twice, for its default and its other exports, and accepts the hot updates.
  'entry.ts': `
import * as worker from './worker'
export * from './worker'

export default worker.default

if (import.meta.hot) import.meta.hot.accept(() => globalThis.viteFixtureLoads.push('hot update'))
`,
  // A page's module, which only the browser loads, and which takes its own hot updates.
  'page.ts': `export const title = 'Home'\n\nif (import.meta.hot) import.meta.hot.accept()\n`,
} satisfies Readonly<Record<string, string>>

let server: ViteDevServer | undefined

afterEach(() => server?.close())

/** The package's entries, as an application's node_modules holds them, each made from this repository's source. */
const entries = {
  '.': 'index', './effect': 'effect/index', './schema': 'schema', './auth': 'auth', './react-server': 'react-server', './paths': 'paths',
  './endpoint': 'endpoint', './drizzle': 'drizzle', './cache': 'cache', './env': 'env',
} satisfies Readonly<Record<string, string>>

/** The package in the application's node_modules, which Vite pre-bundles as it does an installed dependency. */
const installedPackage = async () => {
  const at = `${directory}/node_modules/@popcomputer/web`
  const exports = Object.fromEntries(Object.entries(entries).map(([entry, file]) => [entry, `./${file}.js`]))

  // The application's own, so `@popcomputer/web` no longer names the repository the application is in.
  await Bun.write(`${directory}/package.json`, JSON.stringify({ name: 'application', type: 'module' }))
  await Bun.write(`${at}/package.json`, JSON.stringify({ name: '@popcomputer/web', type: 'module', exports }))
  await Promise.all(Object.values(entries).map((file) => Bun.write(`${at}/${file}.js`, `export * from '${src}/${file}.ts'\n`)))
}

/**
 * Starts the dev server on a fresh copy of the application, and loads its
 * Worker. `optimize` sets the Worker's environment up as the Cloudflare
 * plugin does, pre-bundling the dependencies it finds as it goes, and has the
 * application import this package from its node_modules.
 */
async function devServer(options: { readonly reload: boolean; readonly optimize?: boolean }) {
  const source = options.optimize === true
    ? { ...application, 'app.ts': application['app.ts'].replace(`${src}/index.ts`, '@popcomputer/web') }
    : application
  await Bun.$`rm -rf ${directory}`
  await Promise.all(Object.entries(source).map(([file, text]) => Bun.write(`${directory}/${file}`, text)))
  if (options.optimize === true) await installedPackage()
  globalThis.viteFixtureLoads = []

  const vite = await createServer({
    root: directory,
    // Each test's own, as each application has its node_modules/.vite.
    cacheDir: `${directory}/.vite`,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    plugins: options.reload ? [reloadWorkerModules()] : [],
    server: { middlewareMode: true, ws: false, watch: null },
    environments: options.optimize === true
      ? { ssr: { resolve: { noExternal: true }, optimizeDeps: { noDiscovery: false, entries: ['entry.ts'] } } }
      : {},
  })
  server = vite
  // What the module runner reports, as the dev server's terminal shows it.
  const logged: Array<string> = []
  const runner = createServerModuleRunner(vite.environments.ssr, {
    hmr: { logger: { debug: () => undefined, error: (message) => void logged.push(String(message)) } },
  })
  await runner.import('/entry.ts')

  return { vite, edit: editIn(vite), request: requestTo(runner), logged }
}

/** Changes a file of the application, as an editor saves it, and waits for Vite to send the updates it makes. */
const editIn = (vite: ViteDevServer) => async (file: string, source: string) => {
  const path = `${directory}/${file}`

  await Bun.write(path, source)
  await Promise.all(vite.watcher.listeners('change').map(async (listener) => listener(path)))
}

/** Asks the Worker the module runner holds now, as the Cloudflare plugin does for each request. */
const requestTo = (runner: ModuleRunner) => async (path: string) => {
  const entry: { default: { fetch(request: Request): Promise<Response> } } = await runner.import('/entry.ts')
  const response = await entry.default.fetch(new Request(`http://localhost${path}`))

  return `${response.status} ${await response.text()}`
}

/** What `read` answers, or the error it fails with, once that includes `expected`; or its last answer, after a second. */
async function eventually(read: () => Promise<string>, expected: string): Promise<string> {
  let last = ''

  for (let attempt = 0; attempt < 50; attempt++) {
    last = await read().catch(String)
    if (last.includes(expected)) return last
    await Bun.sleep(20)
  }

  return last
}

const loads = async () => globalThis.viteFixtureLoads.join(', ')

describe('reloadWorkerModules', () => {
  test('an edit to the routes takes effect without a restart', async () => {
    const { edit, request } = await devServer({ reload: true })

    await edit('routes.ts', routesWith(hello, bye))

    expect(await eventually(() => request('/bye'), '200 bye')).toBe('200 bye')
    expect(await request('/hello')).toBe('200 hello')
    // The application ran again from its first module, on a new app.
    expect(await loads()).toBe('app, routes, app, routes')
  })

  test('an edit to a module the routes import takes effect without a restart', async () => {
    const { edit, request } = await devServer({ reload: true })

    await edit('greeting.ts', `export const greeting = 'hello again'\n`)

    expect(await eventually(() => request('/hello'), '200 hello again')).toBe('200 hello again')
  })

  test('a route registered twice in one load is still refused, and the fix is served', async () => {
    const { edit, request } = await devServer({ reload: true })

    await edit('routes.ts', routesWith(hello, hello))

    expect(await eventually(() => request('/hello'), 'registered twice')).toContain(
      'GET /hello is registered twice; the second registration is never reached.'
    )

    await edit('routes.ts', routesWith(hello))

    expect(await eventually(() => request('/hello'), '200 hello')).toBe('200 hello')
  })

  test('the Worker’s main module keeps its hot update, on the app already loaded', async () => {
    const { edit, request } = await devServer({ reload: true })

    await edit('worker.ts', `${application['worker.ts']}\nexport const edited = true\n`)

    expect(await eventually(loads, 'hot update')).toBe('app, routes, hot update')
    expect(await request('/hello')).toBe('200 hello')
  })

  test('the browser’s modules keep Vite’s own update, and a file the Worker never loaded changes nothing in it', async () => {
    const { vite, edit } = await devServer({ reload: true })
    const browser = spyOn(vite.environments.client.hot, 'send')
    const worker = spyOn(vite.environments.ssr.hot, 'send')
    await vite.environments.client.transformRequest('/page.ts')

    await edit('page.ts', `${application['page.ts']}export const edited = true\n`)
    await edit('README.md', '# Notes\n')

    expect(browser.mock.calls).toMatchObject([[{ type: 'update' }]])
    expect(worker).not.toHaveBeenCalled()
  })

  test('a first import of another of the package’s entries loads the Worker once, without Vite re-optimising', async () => {
    const { vite, edit, request, logged } = await devServer({ reload: true, optimize: true })
    const sent = spyOn(vite.environments.ssr.hot, 'send')

    await edit('greeting.ts', `import { kvCache } from '@popcomputer/web/cache'\n\nexport const greeting = typeof kvCache\n`)

    expect(await eventually(() => request('/hello'), '200 function')).toBe('200 function')
    // Re-optimising invalidated every module the reload was loading, which ran
    // the routes a second time on the app already loaded, and then reloaded.
    expect(logged).toEqual([])
    const reloads = sent.mock.calls.map((call) => JSON.stringify(call)).filter((call) => call.includes('"full-reload"'))
    expect(reloads).toEqual([JSON.stringify([{ type: 'full-reload' }])])
  })

  test('pre-bundles each of the package’s entries a Worker imports, only where the Worker’s dependencies are pre-bundled', async () => {
    const { exports } = await Bun.file(`${import.meta.dir}/../package.json`).json()
    // A Worker's environment as the Cloudflare plugin declares it, beside Vite's own two.
    const { environments } = await resolveConfig({
      root: directory,
      configFile: false,
      logLevel: 'silent',
      plugins: [reloadWorkerModules()],
      environments: { worker: { optimizeDeps: { noDiscovery: false } } },
    }, 'serve')
    // Entries a Worker never imports, which do not bundle for one.
    const elsewhere = [
      './react',
      './lint',
      './lint/anti-slop',
      './lint/test-slop',
      './lint/effect-strict',
      './lint/ui-craft',
      './audit',
      './fence',
      './testing',
      './fuzz',
      './vite',
      './runtime-abi',
      './verify',
    ]

    expect(environments.worker.optimizeDeps.include).toEqual(
      Object.keys(exports).filter((entry) => !elsewhere.includes(entry)).map((entry) => `@popcomputer/web${entry.slice(1)}`)
    )
    expect(environments.client.optimizeDeps.include).toEqual([])
    expect(environments.ssr.optimizeDeps.include).toEqual([])
  })

  test('without it, an edit to the routes registers every route a second time, and the error names it', async () => {
    const { edit, request } = await devServer({ reload: false })

    await edit('routes.ts', routesWith(hello, bye))

    const failure = await eventually(() => request('/bye'), 'registered twice')

    expect(failure).toContain('GET /hello is registered twice')
    expect(failure).toContain("Without reloadWorkerModules() from @popcomputer/web/vite in vite.config.ts's plugins, add it.")
    // And says what to do when vite.config.ts has the plugin already, as when
    // Vite re-optimises a dependency the plugin does not pre-bundle.
    expect(failure).toContain('With it, this follows Vite\'s "optimized dependencies changed. reloading"')
    expect(failure).toContain('restart the dev server if they are not')
  })
})

/** Dispatch one synthetic HTTP request through Vite's Connect middleware stack. */
function dispatchViteMiddleware(
  viteServer: ViteDevServer,
  request: {
    readonly url: string
    readonly method?: string
    readonly headers?: Record<string, string>
  }
): Promise<{
  readonly status: number
  readonly headers: Readonly<Record<string, OutgoingHttpHeader>>
  readonly rawHeaders: ReadonlyArray<string>
  readonly body: string
}> {
  return new Promise((resolve, reject) => {
    const headerMap: Record<string, OutgoingHttpHeader> = {}
    const rawHeaders: string[] = []
    let status = 200
    const chunks: Buffer[] = []
    let ended = false

    const mockReq = {
      url: request.url,
      originalUrl: request.url,
      method: request.method ?? 'GET',
      headers: { host: 'localhost:5173', ...(request.headers ?? {}) },
    } as unknown as IncomingMessage

    const mockRes = {
      destroyed: false,
      get writableEnded() {
        return ended
      },
      get statusCode() {
        return status
      },
      set statusCode(value: number) {
        status = value
      },
      setHeader(name: string, value: OutgoingHttpHeader) {
        headerMap[name.toLowerCase()] = value
      },
      getHeader(name: string) {
        return headerMap[name.toLowerCase()]
      },
      removeHeader(name: string) {
        delete headerMap[name.toLowerCase()]
      },
      writeHead(
        code: number,
        messageOrHeaders?: string | OutgoingHttpHeaders | OutgoingHttpHeader[],
        maybeHeaders?: OutgoingHttpHeaders | OutgoingHttpHeader[]
      ) {
        status = code
        const hdrs = typeof messageOrHeaders === 'string' ? maybeHeaders : messageOrHeaders
        if (Array.isArray(hdrs)) {
          for (let i = 0; i + 1 < hdrs.length; i += 2) {
            const key = String(hdrs[i])
            const value = String(hdrs[i + 1])
            rawHeaders.push(key, value)
            headerMap[key.toLowerCase()] = value
          }
        } else if (hdrs !== undefined) {
          for (const [key, value] of Object.entries(hdrs)) {
            if (value !== undefined) {
              headerMap[key.toLowerCase()] = value
              rawHeaders.push(key, Array.isArray(value) ? value.join(', ') : String(value))
            }
          }
        }
        return mockRes
      },
      write(chunk: string | Uint8Array, encodingOrCb?: BufferEncoding | (() => void), maybeCb?: () => void) {
        const encoding = typeof encodingOrCb === 'string' ? encodingOrCb : 'utf8'
        const cb = typeof encodingOrCb === 'function' ? encodingOrCb : maybeCb
        chunks.push(Buffer.isBuffer(chunk) ? chunk : typeof chunk === 'string' ? Buffer.from(chunk, encoding) : Buffer.from(chunk))
        cb?.()
        return true
      },
      end(chunkOrCb?: string | Uint8Array | (() => void), encodingOrCb?: BufferEncoding | (() => void), maybeCb?: () => void) {
        if (chunkOrCb !== undefined && typeof chunkOrCb !== 'function') {
          const encoding = typeof encodingOrCb === 'string' ? encodingOrCb : 'utf8'
          chunks.push(Buffer.isBuffer(chunkOrCb) ? chunkOrCb : typeof chunkOrCb === 'string' ? Buffer.from(chunkOrCb, encoding) : Buffer.from(chunkOrCb))
        }
        const cb = typeof chunkOrCb === 'function' ? chunkOrCb : typeof encodingOrCb === 'function' ? encodingOrCb : maybeCb
        ended = true
        cb?.()
        resolve({
          status,
          headers: headerMap,
          rawHeaders,
          body: Buffer.concat(chunks).toString('utf8'),
        })
        return mockRes
      },
    } as unknown as ServerResponse

    viteServer.middlewares(mockReq, mockRes, (err?: unknown) => {
      if (err !== undefined) reject(err)
      else resolve({ status: 404, headers: headerMap, rawHeaders, body: '' })
    })
  })
}

describe('reloadWorkerModules dev SSR stylesheet injection', () => {
  async function ssrDevServer(options: { readonly ssrStyles?: boolean } = {}) {
    await Bun.$`rm -rf ${directory}`
    await Promise.all([
      Bun.write(`${directory}/package.json`, JSON.stringify({ name: 'ssr-fixture', type: 'module' })),
      Bun.write(`${directory}/src/styles.css`, 'body { color: #111; }\n'),
      Bun.write(`${directory}/src/pages/home.css`, '.hero { font-weight: 700; }\n'),
      Bun.write(`${directory}/src/pages/Home.tsx`, "import './home.css'\nimport rawCss from './ignored.css?raw'\nexport const Home = () => rawCss\n"),
      Bun.write(`${directory}/src/pages/ignored.css`, '.ignored { display: none; }\n'),
      Bun.write(`${directory}/src/main.tsx`, "import './styles.css'\nimport { Home } from './pages/Home'\nconsole.log(Home)\n"),
    ])

    const vite = await createServer({
      root: directory,
      cacheDir: `${directory}/.vite`,
      configFile: false,
      logLevel: 'silent',
      appType: 'custom',
      plugins: [reloadWorkerModules(options)],
      server: { middlewareMode: true, ws: false, watch: null },
    })
    server = vite

    const page = { component: 'Home', props: {}, url: '/', version: '1' }
    const renderDoc = createTemplate({
      title: 'Fixture',
      scripts: [viteHelpers.script('/src/main.tsx', 'http://localhost:5173')],
      head: viteHelpers.hmrHead('http://localhost:5173'),
    })
    const renderAlreadyStyled = createTemplate({
      title: 'Fixture',
      scripts: [viteHelpers.script('/src/main.tsx', 'http://localhost:5173')],
      head: viteHelpers.hmrHead('http://localhost:5173', { styles: ['/src/styles.css'] }),
    })

    // Simulate @cloudflare/vite-plugin's post-middleware invoking the Worker and forwarding headers/body.
    vite.middlewares.use((req, res, next) => {
      if (req.url === '/') {
        const html = renderDoc(page, undefined, { html: '<main class="hero">Hello</main>', head: [] })
        res.writeHead(200, [
          'Content-Type', 'text/html; charset=UTF-8',
          'Content-Length', String(Buffer.byteLength(html, 'utf8')),
          RENDER_MODE_HEADER, 'server',
          'Set-Cookie', 'a=1; Path=/',
          'Set-Cookie', 'b=2; Path=/',
        ])
        res.end(html)
        return
      }
      if (req.url === '/already-styled') {
        const html = renderAlreadyStyled(page, undefined, { html: '<main>Styled</main>', head: [] })
        res.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8', [RENDER_MODE_HEADER]: 'server' })
        res.end(html)
        return
      }
      if (req.url === '/client-only') {
        const html = renderDoc(page)
        res.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8', [RENDER_MODE_HEADER]: 'client' })
        res.end(html)
        return
      }
      if (req.url === '/inertia-json') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-Inertia': 'true' })
        res.end(JSON.stringify(page))
        return
      }
      next()
    })

    return { vite, edit: editIn(vite) }
  }

  test('injects direct compiled stylesheet links into SSR HTML on a cold server and serves them as text/css', async () => {
    const { vite } = await ssrDevServer()

    const res = await dispatchViteMiddleware(vite, {
      url: '/',
      headers: { accept: 'text/html,application/xhtml+xml' },
    })

    expect(res.status).toBe(200)
    expect(res.body).toContain('<link rel="stylesheet" href="/src/styles.css?direct" data-popweb-dev-style="/src/styles.css">')
    expect(res.body).toContain('<link rel="stylesheet" href="/src/pages/home.css?direct" data-popweb-dev-style="/src/pages/home.css">')
    // `?raw` CSS imports are string data, not stylesheets.
    expect(res.body).not.toContain('ignored.css')
    // Entry CSS comes before child component CSS in cascade order.
    expect(res.body.indexOf('/src/styles.css?direct')).toBeLessThan(res.body.indexOf('/src/pages/home.css?direct'))
    // Content-Length matches the injected HTML byte length and multiple Set-Cookie headers survive intact.
    expect(Number(res.headers['content-length'])).toBe(Buffer.byteLength(res.body, 'utf8'))
    const setCookies: string[] = []
    for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
      if (res.rawHeaders[i]?.toLowerCase() === 'set-cookie') setCookies.push(res.rawHeaders[i + 1] ?? '')
    }
    expect(setCookies).toEqual(['a=1; Path=/', 'b=2; Path=/'])

    // The injected ?direct URL serves compiled text/css directly from Vite.
    const cssRes = await dispatchViteMiddleware(vite, {
      url: '/src/styles.css?direct',
      headers: { accept: '*/*' },
    })
    expect(cssRes.status).toBe(200)
    expect(String(cssRes.headers['content-type'])).toContain('text/css')
    expect(cssRes.body).toContain('color: #111')
  })

  test('deduplicates stylesheets already linked in head and picks up newly imported CSS after edits', async () => {
    const { vite, edit } = await ssrDevServer()

    const already = await dispatchViteMiddleware(vite, {
      url: '/already-styled',
      headers: { accept: 'text/html' },
    })
    // /src/styles.css was already linked by vite.hmrHead(..., { styles }), so it appears only once,
    // while child /src/pages/home.css is still added automatically.
    expect(already.body.match(/data-popweb-dev-style="\/src\/styles\.css"/g)).toHaveLength(1)
    expect(already.body).toContain('data-popweb-dev-style="/src/pages/home.css"')

    await Bun.write(`${directory}/src/pages/extra.css`, '.extra { color: green; }\n')
    await edit('src/pages/Home.tsx', "import './home.css'\nimport './extra.css'\nexport const Home = () => null\n")

    const afterEdit = await dispatchViteMiddleware(vite, {
      url: '/',
      headers: { accept: 'text/html' },
    })
    expect(afterEdit.body).toContain('<link rel="stylesheet" href="/src/pages/extra.css?direct" data-popweb-dev-style="/src/pages/extra.css">')
  })

  test('leaves client-rendered HTML, Inertia JSON, and opted-out plugins untouched', async () => {
    const { vite } = await ssrDevServer()

    const csr = await dispatchViteMiddleware(vite, {
      url: '/client-only',
      headers: { accept: 'text/html' },
    })
    expect(csr.body).not.toContain('<link rel="stylesheet"')

    const inertia = await dispatchViteMiddleware(vite, {
      url: '/inertia-json',
      headers: { accept: 'text/html, application/json', 'x-inertia': 'true' },
    })
    expect(JSON.parse(inertia.body).component).toBe('Home')

    await vite.close()
    const disabled = await ssrDevServer({ ssrStyles: false })
    const ssrNoInject = await dispatchViteMiddleware(disabled.vite, {
      url: '/',
      headers: { accept: 'text/html' },
    })
    expect(ssrNoInject.body).not.toContain('<link rel="stylesheet"')
  })
})
