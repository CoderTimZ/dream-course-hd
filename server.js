// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { attachRooms } from './rooms.js'
import { licenseText, sourceText, serviceWorker } from './distribution.js'

const base = fileURLToPath(new URL('.',import.meta.url))
const core = 'node_modules/@wasm-gaming/snes9x-wasm/dist/snes9x/'
const mime = { '.js':'text/javascript', '.wasm':'application/wasm', '.html':'text/html', '.css':'text/css', '.svg':'image/svg+xml', '.woff2':'font/woff2', '.png':'image/png', '.webmanifest':'application/manifest+json' }

export async function serve(port = 8080, testRom, publicOrigin) {
  const site = publicOrigin && new URL(publicOrigin)
  if (site && (testRom || site.protocol!=='https:')) throw Error('Public rooms require HTTPS and local ROM selection.')
  const local = req => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host)
  const files = new Map()
  files.set('/','web/index.html')
  files.set('/snes9x.js',core+'snes9x.js')
  files.set('/snes9x.wasm',core+'snes9x.wasm')
  files.set('/nunito.woff2','node_modules/@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2')
  const downloads = new Map([['/NOTICE.txt',licenseText],['/source.txt',sourceText]])
  const server = createServer(async (req,res) => {
    const path = req.url.split('?')[0]
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    if (req.method !== 'GET' || (!local(req) && (!site || site.host!==req.headers.host))) {
      res.writeHead(403).end()
      return
    }
    try {
      if (downloads.has(path)) {
        const data=await downloads.get(path)()
        res.writeHead(200,{'Content-Type':'text/plain;charset=utf-8'}).end(data)
      } else if (path === '/cartridge' && testRom) {
        res.writeHead(200,{'Content-Type':'application/octet-stream'}).end(testRom)
      } else {
        // Resolve new modules at request time. Only serve simple filenames
        // directly inside web/ and the explicit aliases above.
        const name = path.slice(1)
        const asset = /^\/[a-zA-Z0-9_-]+\.[a-z0-9]+$/.test(path) && Object.hasOwn(mime,extname(name))
        const file = files.get(path) ?? (asset ? 'web/'+name : null)
        if (!file) return res.writeHead(404).end()
        const data = path==='/sw.js' ? await serviceWorker() : await readFile(resolve(base,file))
        res.writeHead(200,{'Content-Type':mime[extname(file)]}).end(data)
      }
    } catch (error) {
      if (error.code==='ENOENT' && !files.has(path)) res.writeHead(404).end()
      else res.writeHead(500).end('Missing game files. Run npm ci first.')
    }
  })
  attachRooms(server,req=>site ? req.headers.origin===site.origin :
    local(req) && req.headers.origin==='http://'+req.headers.host)
  await new Promise((ok,fail) => server.on('error',fail).listen(port,'127.0.0.1',ok))
  return server
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const server = await serve(Number(process.env.PORT || 8080),undefined,process.env.PUBLIC_ORIGIN)
  console.log('Dream Course HD is running at http://127.0.0.1:' + server.address().port)
}
