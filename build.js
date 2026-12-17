import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

// One file works on static hosts, in subdirectories and directly via file:.
// Only bundle the application graph and the explicitly listed dependencies.
const text = path => readFile(path,'utf8')
const data = async (path,type) => 'data:'+type+';base64,'+(await readFile(path)).toString('base64')
const core = 'node_modules/@wasm-gaming/snes9x-wasm/dist/snes9x/snes9x'
const pixel = 'node_modules/@fontsource/press-start-2p'
const nunito = 'node_modules/@fontsource-variable/nunito'
const {outputFiles} = await build({
  entryPoints:['web/app.js'], bundle:true, write:false, format:'esm', target:'es2022'
})
const css = (await text('web/style.css'))
  .replace('pixel.woff2',await data(pixel+'/files/press-start-2p-latin-400-normal.woff2','font/woff2'))
  .replace('nunito.woff2',await data(nunito+'/files/nunito-latin-wght-normal.woff2','font/woff2'))
const engine = await text(core+'.js')
const binary = await data(core+'.wasm','application/wasm')
const js = `${engine}
window.createSnes9xModule = () => createSnes9xModule({locateFile:()=>'${binary}'})
${outputFiles[0].text}`
const html = (await text('web/index.html'))
  .replaceAll('logo.svg',await data('web/logo.svg','image/svg+xml'))
  .replace('<link rel="stylesheet" href="style.css">',()=>`<style>${css}</style>`)
  .replace(/<script src="snes9x.js"[\s\S]*?<\/script>\s*<script src="app.js"[\s\S]*?<\/script>/,
    ()=>`<script type="module">${js.replace(/<\/script/gi,'<\\/script')}</script>`)
if (html.includes('src="app.js"') || !html.includes(binary)) throw Error('Could not inline the player')
const notices = [
  'Snes9x WASM 0.3.1  https://github.com/wasm-gaming/snes9x-wasm',
  'Snes9x  https://github.com/snes9xgit/snes9x/blob/master/LICENSE',
  await text(pixel+'/LICENSE'),await text(nunito+'/LICENSE')
]
await mkdir('dist',{recursive:true})
await writeFile('dist/index.html',html+'\n<!--\n'+notices.join('\n\n')+'\n-->\n')
console.log('Built Dream Course HD in dist/index.html')
