// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { installAssets, licenseText, sourceText, serviceWorker } from './distribution.js'
import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

// Both builds use the same application graph and explicit asset list.
// Never copy the project directory or a cartridge into either output.
const text = path => readFile(path,'utf8')
const core = 'node_modules/@wasm-gaming/snes9x-wasm/dist/snes9x/snes9x'
const nunito = 'node_modules/@fontsource-variable/nunito'
const {outputFiles} = await build({
  entryPoints:['web/app.js'], bundle:true, write:false, format:'esm', target:'es2022'
})
const files = {
  'index.html': await text('web/index.html'),
  'style.css': await text('web/style.css'),
  'app.js': outputFiles[0].text,
  'share.png': await readFile('web/share.png'),
  'logo.svg': await readFile('web/logo.svg'),
  'snes9x.js': await text(core+'.js'),
  'snes9x.wasm': await readFile(core+'.wasm'),
  'xbrz.wasm': await readFile('web/xbrz.wasm'),
  'nunito.woff2': await readFile(nunito+'/files/nunito-latin-wght-normal.woff2')
}

// The standalone page embeds everything. The folder build shares its
// local WASM fallback but only loads it when opened directly from disk.
const data = (name,type) => 'data:'+type+';base64,'+files[name].toString('base64')
const css = files['style.css']
  .replace('nunito.woff2',data('nunito.woff2','font/woff2'))
const binary = data('snes9x.wasm','application/wasm')
const localWasm = `;(factory => {
  window.createSnes9xModule = () => factory({locateFile:()=>'${binary}'})
})(createSnes9xModule);
window.xbrzBinary = '${data('xbrz.wasm','application/wasm')}';`
const js = `${files['snes9x.js']}
${localWasm}
${files['app.js']}`
const html = files['index.html']
  .replace(/  <link rel="(?:manifest|apple-touch-icon)".*\n/g,'')
  .replaceAll('logo.svg',data('logo.svg','image/svg+xml'))
  .replace('<link rel="stylesheet" href="style.css">',()=>`<style>${css}</style>`)
  .replace(/<script src="snes9x.js"[\s\S]*?<\/script>\s*<script src="app.js"[\s\S]*?<\/script>/,
    ()=>`<script type="module">${js.replace(/<\/script/gi,'<\\/script')}</script>`)
if (html.includes('src="app.js"') || !html.includes(binary)) throw Error('Could not inline the player')

// file: pages can load adjacent classic scripts, but browsers block
// external modules and fetches for the WASM binary. The bundled app has
// no imports left. Keep its module scope and top-level await semantics.
files['index.html'] = files['index.html'].replace('src="app.js" type="module"', 'src="app.js" defer')
files['local-wasm.js'] = localWasm
files['app.js'] = `(async () => {
  'use strict'
  if (location.protocol === 'file:') {
    const script = document.createElement('script')
    script.src = 'local-wasm.js'
    const loaded = await new Promise(resolve => {
      script.onload = () => resolve(true)
      script.onerror = () => resolve(false)
      document.head.append(script)
    })
    if (!loaded) {
      document.querySelector('#notice span').textContent =
        'Could not load local-wasm.js. Keep all the site files together and reopen index.html.'
      return
    }
  }
${files['app.js']}
})()
`
files['NOTICE.txt'] = Buffer.from(await licenseText())
for (const name of installAssets) files[name]=await readFile('web/'+name)
files['sw.js']=await serviceWorker(true)
files['source.txt'] = Buffer.from(await sourceText())
await mkdir('dist/site',{recursive:true})
for (const [name,contents] of Object.entries(files))
  await writeFile('dist/site/'+name,contents)
const standalone = html.replace(/href="(NOTICE|source)\.txt"/g, (_,name)=>
  'href="'+data(name+'.txt','text/plain;charset=utf-8')+'"')
await writeFile('dist/index.html',standalone)
console.log('Built Dream Course HD in dist/site/ for hosting or local play and dist/index.html for single-file play')
