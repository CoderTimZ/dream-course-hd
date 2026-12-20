// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { readFile } from 'node:fs/promises'

// Share the same allowlist between the hosted player and both builds.
// Never scan a deployment directory for files to publish.
const licenses = ['NOTICE.txt','LICENSE','licenses/Snes9x.txt','licenses/Snes9x-WASM.txt']
const sources = [
  ...licenses, 'package.json', 'package-lock.json', 'build.js', 'build-xbrz.js', 'distribution.js',
  'web/index.html', 'web/style.css', 'web/logo.svg',
  ...['app','art','console','controls','launch','markers','netplay','obstacles','rails',
    'renderer','room','shaders','sky','sprites','storage','terrain','xbrz'].map(name=>'web/'+name+'.js'),
  ...['License.txt','Changelog.txt','bridge.cpp','xbrz.cpp','xbrz.h','xbrz_config.h',
    'xbrz_tools.h'].map(name=>'vendor/xbrz/'+name)
]

async function collect(files) {
  return (await Promise.all(files.map(async file=>{
    const content=await readFile(new URL(file,import.meta.url),'utf8')
    return '===== '+file+' =====\n'+content
  }))).join('\n')
}

export const licenseText = () => collect([...licenses,
  'node_modules/@fontsource-variable/nunito/LICENSE', 'node_modules/ws/LICENSE'])
export async function sourceText() {
  return [
    'Dream Course HD player — https://github.com/CoderTimZ/dream-course-hd',
    'Save each file under the path between the ===== markers.',
    'With Node.js 22+ and Zig 0.14.1 on PATH, run npm ci, npm run build:xbrz',
    'and npm run build. The generated player is in dist/.',
    '', await collect(sources)
  ].join('\n')
}
