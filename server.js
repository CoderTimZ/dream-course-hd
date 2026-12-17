import { createServer } from 'node:http'
import { readFile, readdir } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { ROM_HASH } from './web/console.js'

const base = fileURLToPath(new URL('.',import.meta.url))
const core = 'node_modules/@wasm-gaming/snes9x-wasm/dist/snes9x/'
const mime = { '.js':'text/javascript', '.wasm':'application/wasm', '.html':'text/html', '.css':'text/css', '.svg':'image/svg+xml', '.woff2':'font/woff2' }

async function cartridge() {
  for (const file of await readdir(base)) {
    if (!/\.(smc|sfc)$/i.test(file)) continue
    let bytes = await readFile(resolve(base,file))
    if (bytes.length === 0x100200) bytes = bytes.subarray(512)
    if (createHash('sha256').update(bytes).digest('hex') === ROM_HASH) return bytes
  }
}

export async function serve(port = 8080) {
  const rom = await cartridge()
  const files = new Map()
  files.set('/','web/index.html')
  files.set('/snes9x.js',core+'snes9x.js')
  files.set('/snes9x.wasm',core+'snes9x.wasm')
  files.set('/pixel.woff2','node_modules/@fontsource/press-start-2p/files/press-start-2p-latin-400-normal.woff2')
  files.set('/nunito.woff2','node_modules/@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2')
  const server = createServer(async (req,res) => {
    const path = req.url.split('?')[0]
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    if (req.method !== 'GET' || !['localhost','127.0.0.1'].includes(req.headers.host?.split(':')[0])) {
      res.writeHead(403).end()
      return
    }
    try {
      if (path === '/cartridge' && rom) {
        res.writeHead(200,{'Content-Type':'application/octet-stream'}).end(rom)
      } else {
        // Resolve new modules at request time. Only serve simple filenames
        // directly inside web/ and the explicit aliases above.
        const name = path.slice(1)
        const asset = /^\/[a-zA-Z0-9_-]+\.[a-z0-9]+$/.test(path) && Object.hasOwn(mime,extname(name))
        const file = files.get(path) ?? (asset ? 'web/'+name : null)
        if (!file) return res.writeHead(404).end()
        const data = await readFile(resolve(base,file))
        res.writeHead(200,{'Content-Type':mime[extname(file)]}).end(data)
      }
    } catch (error) {
      if (error.code==='ENOENT' && !files.has(path)) res.writeHead(404).end()
      else res.writeHead(500).end('Missing game files. Run npm ci first.')
    }
  })
  await new Promise((ok,fail) => server.on('error',fail).listen(port,'127.0.0.1',ok))
  return server
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const server = await serve(Number(process.env.PORT || 8080))
  console.log('Dream Course is running at http://127.0.0.1:' + server.address().port)
}
