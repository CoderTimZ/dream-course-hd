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
  'pixel.woff2': await readFile(pixel+'/files/press-start-2p-latin-400-normal.woff2'),
  'nunito.woff2': await readFile(nunito+'/files/nunito-latin-wght-normal.woff2')
}

// Inline the same assets for browsers that block module and WASM requests
// from file: URLs. The hosted version keeps the original relative URLs.
const data = (name,type) => 'data:'+type+';base64,'+files[name].toString('base64')
const css = files['style.css']
  .replace('pixel.woff2',data('pixel.woff2','font/woff2'))
  .replace('nunito.woff2',data('nunito.woff2','font/woff2'))
const binary = data('snes9x.wasm','application/wasm')
const js = `${files['snes9x.js']}
window.createSnes9xModule = () => createSnes9xModule({locateFile:()=>'${binary}'})
${files['app.js']}`
const html = files['index.html']
  .replaceAll('logo.svg',data('logo.svg','image/svg+xml'))
  .replace('<link rel="stylesheet" href="style.css">',()=>`<style>${css}</style>`)
  .replace(/<script src="snes9x.js"[\s\S]*?<\/script>\s*<script src="app.js"[\s\S]*?<\/script>/,
    ()=>`<script type="module">${js.replace(/<\/script/gi,'<\\/script')}</script>`)
if (html.includes('src="app.js"') || !html.includes(binary)) throw Error('Could not inline the player')
const notices = [
  'Snes9x WASM 0.3.1  https://github.com/wasm-gaming/snes9x-wasm',
  'Snes9x  https://github.com/snes9xgit/snes9x/blob/master/LICENSE',
  await text(pixel+'/LICENSE'),await text(nunito+'/LICENSE')
]
await mkdir('dist/site',{recursive:true})
for (const [name,contents] of Object.entries(files))
  await writeFile('dist/site/'+name,contents)
await writeFile('dist/site/NOTICE.txt',notices.join('\n\n')+'\n')
await writeFile('dist/index.html',html+'\n<!--\n'+notices.join('\n\n')+'\n-->\n')
console.log('Built Dream Course HD for hosting in dist/site/ and standalone play in dist/index.html')
