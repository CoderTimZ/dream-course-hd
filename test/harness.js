// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { createRequire } from 'node:module'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { boot } from '../web/console.js'

export const rom = readFileSync(readdirSync('.').find(file => /\.(smc|sfc)$/i.test(file)))
export const runtime = resolve('node_modules/@wasm-gaming/snes9x-wasm/dist/snes9x/snes9x.js')
const factory = Function('module', 'require', '__dirname',
  readFileSync(runtime, 'utf8') + '\nreturn createSnes9xModule')({}, createRequire(import.meta.url), dirname(runtime))

export async function machine(cartridge=rom) {
  const core = await factory()
  const game = await boot(() => core, cartridge)
  return { game, core, memory: game.memory }
}
