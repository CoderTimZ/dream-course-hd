import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

// Both builds use the same application graph and explicit asset list.
// Never copy the project directory or a cartridge into either output.
const text = path => readFile(path,'utf8')
const core = 'node_modules/@wasm-gaming/snes9x-wasm/dist/snes9x/snes9x'
const pixel = 'node_modules/@fontsource/press-start-2p'
const nunito = 'node_modules/@fontsource-variable/nunito'
const {outputFiles} = await build({
  entryPoints:['web/app.js'], bundle:true, write:false, format:'esm', target:'es2022'
})
const files = {
  'index.html': await text('web/index.html'),
  'style.css': await text('web/style.css'),
  'app.js': outputFiles[0].text,
  'logo.svg': await readFile('web/logo.svg'),
  'snes9x.js': await text(core+'.js'),
  'snes9x.wasm': await readFile(core+'.wasm'),
  'xbrz.wasm': await readFile('web/xbrz.wasm'),
  'pixel.woff2': await readFile(pixel+'/files/press-start-2p-latin-400-normal.woff2'),
  'nunito.woff2': await readFile(nunito+'/files/nunito-latin-wght-normal.woff2')
}

// The standalone page embeds everything. The folder build shares its
// local WASM fallback but only loads it when opened directly from disk.
const data = (name,type) => 'data:'+type+';base64,'+files[name].toString('base64')
const css = files['style.css']
  .replace('pixel.woff2',data('pixel.woff2','font/woff2'))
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
const xbrzFiles = ['build-xbrz.js', ...[
  'License.txt','Changelog.txt','bridge.cpp','xbrz.cpp','xbrz.h','xbrz_config.h','xbrz_tools.h'
].map(name=>'vendor/xbrz/'+name)]
const xbrzSource = [
  'xBRZ 1.9 by Zenju, https://sourceforge.net/projects/xbrz/files/xBRZ/',
  'Dream Course HD adds a WASM adapter and caches color distances on demand.',
  'Save each file below at the indicated path. Create an empty web directory.',
  'With Node 22+ and Zig 0.14.1 on PATH, run node build-xbrz.js to make web/xbrz.wasm.',
  ...await Promise.all(xbrzFiles.map(async name=>'\n===== '+name+' =====\n'+await text(name)))
].join('\n')
const notices = [
  'xBRZ 1.9 © Zenju, GPL v3. See the included xBRZ source and License.txt.',
  'Snes9x WASM 0.3.1  https://github.com/wasm-gaming/snes9x-wasm',
  'Snes9x  https://github.com/snes9xgit/snes9x/blob/master/LICENSE',
  await text(pixel+'/LICENSE'),await text(nunito+'/LICENSE')
]
await mkdir('dist/site',{recursive:true})
for (const [name,contents] of Object.entries(files))
  await writeFile('dist/site/'+name,contents)
await writeFile('dist/site/NOTICE.txt',notices.join('\n\n')+'\n')
await writeFile('dist/site/xbrz-source.txt',xbrzSource)
await writeFile('dist/index.html',html.replace('</body>',()=>
  '<script type="text/plain" id="xbrz-source">\n'+xbrzSource+'\n</script>\n</body>')+
  '\n<!--\n'+notices.join('\n\n')+'\n-->\n')
console.log('Built Dream Course HD in dist/site/ for hosting or local play and dist/index.html for single-file play')
