// The USA release's data tables and WRAM offsets are region-specific.
export const ROM_HASH = '0f984dc5fe8293f75e3b8fad98b0cb564706d9b1e3902b56415aa399c2d4df2b'
export const word = (bytes, i) => bytes[i] | (bytes[i + 1] << 8)
export const signed = (bytes, i) => word(bytes, i) << 16 >> 16
export const fixed = (bytes, low, high) => signed(bytes, high) + word(bytes, low) / 65536
export const spriteBuckets = Array.from({length:10},(_,i)=>0x2884 + 0x182*i)

// Snes9x-wasm 0.3.1 has a fixed-size heap. These read-only views describe
// this particular compiled module, not a portable Snes9x ABI. See the
// snapshot cross-check in test/core.test.js before changing core versions.
const layout = {
  ram: [0x14f814, 0x20000], vram: [0x16f838, 0x10000],
  cgram: [0x467a6, 512], oam: [0x46fbc, 544],
  scroll: [0x46772, 36],
}

// Sample the game's look-ahead on simulation ticks, including skipped
// video frames. This keeps camera tracking independent of monitor refresh,
// resize events and how many times the same frame is drawn.
function trackScroll(memory) {
  const {ram,registers,scrollHistory} = memory
  if (registers[7]!==0x51) {
    memory.scrollMap = -1
    memory.warpStart = null
    memory.panStart = null
    return
  }
  const map = word(ram,0xabb2)
  const x = signed(ram,0x86), y = signed(ram,0x88)+1
  // The ball stays at the entrance while the game pans to the exit.
  // Remember the start of the pan even on skipped video frames.
  // The last displayed queue can still be warping one tick after the
  // simulation has cleared the flag. Keep its pan reference until both
  // have switched to the exit, including during a queue rebuild.
  if (memory.scrollMap!==map || (!word(ram,0x6a48) && !word(memory.displayRam??ram,0x6a48)))
    memory.warpStart=null
  else memory.warpStart ??= [x,y]
  // Keep camera cuts and course changes instantaneous.
  if (memory.scrollMap!==map || Math.abs(x-scrollHistory[0])>16 || Math.abs(y-scrollHistory[1])>16) {
    memory.panStart = null
    for (let i=0;i<14;i+=2) {
      scrollHistory[i]=x
      scrollHistory[i+1]=y
    }
    memory.scrollMap=map
  } else {
    scrollHistory.copyWithin(2,0,12)
    scrollHistory[0]=x
    scrollHistory[1]=y
  }
  // Y + D-pad sets the survey flag one tick before scrolling and
  // keeps it set through the return. Retain the origin until the last
  // moving sample has left the camera's smoothing window.
  if (word(ram,0x6aae)) {
    memory.panStart ??= [x,y]
    memory.panTail = scrollHistory.length/2 - 1
  } else if (memory.panStart && --memory.panTail<=0) memory.panStart=null
}

// A short symmetric kernel on the latest seven scroll samples removes
// integer-pixel steps and settles exactly when the camera comes to rest.
function smoothScroll(history,i) {
  return (history[i]+3*history[i+2]+5*history[i+4]+6*history[i+6]+
    5*history[i+8]+3*history[i+10]+history[i+12])/24
}

export async function boot(factory, rom, save, sampleRate = 48000) {
  if (rom.length === 0x100200) rom = rom.subarray(512)
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', rom))
  if (Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') !== ROM_HASH)
    throw new Error('Choose the original US release of Kirby’s Dream Course (.smc or .sfc).')

  const core = await factory()
  if (!core._s9xwasm_setup(sampleRate, 0, 2)) throw new Error('Could not initialize Snes9x.')
  const ptr = core._malloc(rom.length)
  core.HEAPU8.set(rom, ptr)
  const loaded = core._s9xwasm_load_rom(ptr, rom.length)
  core._free(ptr)
  if (!loaded || core._s9xwasm_sram_size() !== 8192) throw new Error('Unexpected Snes9x build or memory layout.')

  const heap = core.HEAPU8
  const sram = heap.subarray(core._s9xwasm_sram_ptr(), core._s9xwasm_sram_ptr() + core._s9xwasm_sram_size())
  if (save?.length === sram.length) sram.set(save)
  const memory = { rom, scrollHistory:new Int16Array(14), scrollMap:-1 }
  for (const [name, [address, length]] of Object.entries(layout))
    memory[name] = heap.subarray(address, address + length)
  // FillRAM and SRAM are allocated together after environment setup,
  // which has different allocation sizes in Node and the browser.
  const regs = sram.byteOffset - (0x13ddc18 - 0x7d7b10)
  memory.registers = heap.subarray(regs, regs + 64)
  // Save complete draw queues and their world anchors on simulation
  // ticks, even when the browser skips presenting a frame.
  let spriteRam = new Uint8Array(0x10000)
  let nextRam = new Uint8Array(0x10000)
  const spriteOam = new Uint8Array(memory.oam.length)
  let spriteMap = -1
  function trackSprites() {
    const {ram,oam,registers} = memory
    memory.spriteRam = memory.displayRam = undefined
    if (registers[7] !== 0x51 || registers[0] & 0x80) {
      spriteMap = -1
      return
    }
    const map = word(ram,0xabb2)
    // A queue rebuild can begin one tick before the aiming flag is
    // set. If the queue is empty, only reuse it while hardware OAM
    // still displays the previous sprites on this same course.
    const busy = ram[0x4b] & 1
    if (busy || !spriteBuckets.some(base=>word(ram,base+0x180))) {
      if (spriteMap===map && (busy || oam.every((b,i)=>b===spriteOam[i])))
        memory.spriteRam = memory.displayRam = spriteRam
      else spriteMap = -1
      return
    }
    // The PPU displays the previous tick's queue while the game builds
    // the next one. Match the layout to the graphics already in VRAM.
    if (spriteMap===map) memory.displayRam = spriteRam
    nextRam.set(ram.subarray(0,nextRam.length))
    const previous = spriteRam
    spriteRam = nextRam
    nextRam = previous
    spriteOam.set(oam)
    spriteMap = map
  }

  const audio = core._s9xwasm_audio_ptr()

  return {
    memory, sram, hz: core._s9xwasm_framerate_micro() / 1e6,
    step(one = 0, two = 0, skipVideo = false) {
      core._s9xwasm_input(0, one)
      core._s9xwasm_input(1, two)
      core._s9xwasm_skip_render(+skipVideo)
      const count = core._s9xwasm_exec()
      trackSprites()
      trackScroll(memory)
      if (!skipVideo) {
        const video = core._s9xwasm_frame_rgba()
        memory.frame = heap.subarray(video, video + 256 * 224 * 4)
      }
      return core.HEAP16.subarray(audio >> 1, (audio >> 1) + count)
    },
  }
}

export function courseFrame({ ram, vram, registers: r, scroll, scrollMap, scrollHistory, warpStart, panStart }, includeFades=false) {
  // Distinguish the streamed playfield from the intro diorama, results
  // screen, course selection and a saved level still sitting in RAM.
  if ((r[5] & 0x37) !== 1 || r[7] !== 0x51 || r[8] !== 0x59 || r[11] ||
      !((r[0x2c] | r[0x2d]) & 2) || (r[6] & 0xf0)) return null
  // The 3D view stays active throughout both fades. Black and forced
  // blank still separate the course from the menus and scorecard.
  if (r[0]!==15 && (!includeFades || r[0]===0 || r[0]>15)) return null
  if (word(vram, 0x7800) === 0x1941 && word(vram, 0x7802) === 0x1942 &&
      word(vram, 0x7840) === 0x1943) return null
  // Demo Play Select restores its background but leaves the last course
  // dimensions, map and video mode in place after the demo ends.
  if (word(vram, 0x7800) === 0x0501 && word(vram, 0x7802) === 0x0502 &&
      word(vram, 0x7804) === 0x4102) return null
  const width = word(ram, 0x8b92), height = word(ram, 0x8b94)
  if (!width || !height || width * height > 2048 || width * height !== word(ram, 0x8b90)) return null
  // The PPU latches scroll for the displayed frame while WRAM can be
  // preparing the following frame. Lift the low ten bits into map space.
  function unwrap(origin, raster) {
    return origin + ((raster - origin + 512) & 1023) - 512
  }
  const id=word(ram,0xabb2)
  return {
    id, width, height,
    ox: signed(ram, 0x8b9c), oy: signed(ram, 0x8b9e),
    sx: unwrap(signed(ram, 0x86), word(scroll, 0)),
    sy: unwrap(signed(ram, 0x88), word(scroll, 2)) + 1,
    cameraX: scrollMap===id ? smoothScroll(scrollHistory,0) : undefined,
    cameraY: scrollMap===id ? smoothScroll(scrollHistory,1) : undefined,
    warpStart, panStart,
    skyX: word(scroll, 24) & 255, skyY: (word(scroll, 26) + 1) & 255,
  }
}
