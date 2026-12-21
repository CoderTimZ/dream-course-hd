// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { detectLayout, headerSize, ROM_HASH, validSize, romError, word, spriteBuckets, spritePointer } from './rom-layout.js'
export { ROM_HASH, validSize, romError, word, spriteBuckets, spritePointer }
export const signed = (bytes, i) => word(bytes, i) << 16 >> 16
export const fixed = (bytes, low, high) => signed(bytes, high) + word(bytes, low) / 65536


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
    memory.revealStart = null
    memory.cupTour = null
    memory.turn = null
    memory.player = null
    memory.departureY = null
    return
  }
  const map = word(ram,0xabb2)
  const x = signed(ram,0x86), y = signed(ram,0x88)+1
  // The finisher slot is unset until the ball has settled. Remember the
  // actual framing here, before the departure star scrolls into the sky.
  if (memory.scrollMap!==map || word(ram,0x6a02)===0xffff) memory.departureY=null
  else memory.departureY ??= y
  // The ball stays at the entrance while the game pans to the exit.
  // Remember the start of the pan even on skipped video frames.
  // The last displayed queue can still be warping one tick after the
  // simulation has cleared the flag. Keep its pan reference until both
  // have switched to the exit, including during a queue rebuild.
  if (memory.scrollMap!==map || (!word(ram,0x6a48) && !word(memory.displayRam??ram,0x6a48)))
    memory.warpStart=null
  else memory.warpStart ??= [x,y]
  // In versus play the active slot can switch well before the scroll
  // starts. Hold the previous pivot until the pan, then transfer depth
  // as well as position. Coincident screen positions need no SNES pan.
  const shown=memory.displayRam??ram
  const player=shown[0x17ff] && signed(shown,0x87e)>=0 && signed(shown,0x880)>=0
    ? shown[0x1803]&2 : null
  if (player==null) memory.turn=null
  else if (memory.player!=null && memory.player!==player)
    memory.turn={from:memory.player,wait:0,progress:0}
  memory.player=player
  const turn=memory.turn
  if (turn && (turn.progress || x!==scrollHistory[0] || y!==scrollHistory[1] || ++turn.wait>20)) {
    turn.progress+=1/32
    if (turn.progress>=1) memory.turn=null
  }
  // Keep camera cuts and course changes instantaneous.
  if (memory.scrollMap!==map || Math.abs(x-scrollHistory[0])>16 || Math.abs(y-scrollHistory[1])>16) {
    memory.turn = null
    memory.panStart = null
    memory.revealStart = null
    memory.cupTour = null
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
  // The tour flag first appears AFTER the first step. Start at the
  // preceding scroll, and ease the last samples back to that same point.
  // On return the ball can already be moving again. Don't feed its new
  // scroll into the cup pan while the kernel still holds old samples.
  const touring=word(ram,0x6a8c)
  // The formation event also runs when the native camera never pans.
  // Count simulation ticks so a custom tour survives skipped video frames.
  if (touring && word(ram,0x6a0a)<64) {
    // Allow ten preparation ticks for the cartridge
    // to decide to pan. Don't start a fallback tour during that lead-in.
    if (!memory.cupTour || memory.cupTour.release)
      memory.cupTour={age:-10,release:0,panned:!!word(ram,0x6a90)}
    memory.cupTour.age++
    if (!word(ram,0x6ab0)) memory.cupTour.panned=true
  } else if (memory.cupTour && ++memory.cupTour.release>=20) memory.cupTour=null
  if (touring && !word(ram,0x6ab0) && !memory.revealStart) {
    memory.revealStart=[scrollHistory[2],scrollHistory[3]]
    memory.revealHistory=scrollHistory.slice()
  }
  if (memory.revealStart) {
    const history=memory.revealHistory
    if (touring) {
      history.set(scrollHistory)
      memory.revealTail=history.length/2-1
    } else if (--memory.revealTail<=0) memory.revealStart=null
    else {
      history.copyWithin(2,0,12)
      history.set(memory.revealStart)
    }
  }
}

// A short symmetric kernel on the latest seven scroll samples removes
// integer-pixel steps and settles exactly when the camera comes to rest.
function smoothScroll(history,i) {
  return (history[i]+3*history[i+2]+5*history[i+4]+6*history[i+6]+
    5*history[i+8]+3*history[i+10]+history[i+12])/24
}

// Number of game ticks per color in each course palette cycle. Only
// interpolate the surface colors, never the cartridge's palette itself.
const glowTicks = [
  [127,3],                       // green rail
  [196,4],[199,8],               // tee border and ring
  [113,6],[106,2],               // spike bed and vent
  [74,4],[75,4],                 // sun/moon
  [77,4],[78,4],[79,4],          // rotating floor switch
  [93,4],[94,4],[95,4],          // water switch
]

function trackCourse(memory) {
  const {ram,cgram}=memory
  const field=courseFrame(memory,true)
  if(!field) {
    memory.glows=null
    memory.courseShapes=null
    return
  }
  // The victory sequence reuses the shape table as scratch space.
  // Retain it even when 3D is first enabled during the departure.
  if(memory.courseShapes?.id!==field.id)
    memory.courseShapes={id:field.id,data:ram.slice(0x6b90,0x6b90+field.width*field.height)}
  // A day/night swap changes the course palette in a single tick.
  const floor=word(cgram,115*2)
  if(memory.glows?.id!==field.id || memory.glows.floor!==floor) {
    // The presence of a boost panel doubles the shared WARP cycle.
    const tiles=ram.subarray(0x8390,0x8390+field.width*field.height)
    const warpTicks=tiles.some(k=>k>=0x18 && k<=0x1b) ? 4 : 8
    const colors=[...glowTicks,[111,warpTicks],[109,warpTicks]].map(([ink,ticks])=>{
      const value=word(cgram,ink*2)
      return {ink,ticks,from:value,to:value,age:ticks}
    })
    memory.glows={id:field.id,floor,colors}
    return
  }
  // Finish on the last tick of each pose, including when video is
  // skipped. Holding a color or redrawing a frame never starts a cycle.
  for(const color of memory.glows.colors) {
    const value=word(cgram,color.ink*2)
    if(value!==color.to) {
      color.from=color.to
      color.to=value
      color.age=1
    } else if(color.age<color.ticks) color.age++
  }
}

// The pool alternately brightens the two edges of a checker. Interpolate
// each eight-tick palette step on the game clock, including skipped frames.
function trackWater(memory) {
  const {cgram,registers}=memory
  if (registers[7]!==0x51) {
    memory.wave=0
    return
  }
  const dark=word(cgram,67*2)
  const phase=Number(word(cgram,66*2)!==dark)-Number(word(cgram,68*2)!==dark)
  const last=memory.wave ?? 0
  memory.wave=last+Math.max(-1/8,Math.min(1/8,phase-last))
}

// The rotating floor cycles through ten tile images per quarter turn.
// Each lasts four ticks. Reach the displayed angle on its last tick
// so a switch can stop the disc without overshoot.
const spinnerFrames=[0,0x8000,0xe000,0x1e00,0x0700,0x03c0,0x00e0,0x0078,0x0007,0x0001]
function trackSpinner(memory) {
  const {vram,registers,spinnerTick}=memory
  const frame=spinnerFrames.indexOf(vram[0x306*32]*256+vram[0x307*32])
  if(registers[7]!==0x51 || frame<0) {
    memory.spinnerTick=undefined
    return
  }
  const target=frame*4
  const last=spinnerTick ?? target
  const delta=(target-last+60)%40-20
  // Snap on discontinuous changes such as a new course.
  memory.spinnerTick=Math.abs(delta)>4 ? target : (last+Math.sign(delta)+40)%40
}

// Conveyor inks rotate by one stripe every four ticks. Follow the black
// stripe through CGRAM and remove the remaining offset in quarter steps.
function trackBelt(memory) {
  const {cgram,registers}=memory
  let black
  if (registers[7]===0x51) {
    for(let i=0;i<4;i++) if(word(cgram,2*(65+i))===0) { black=i; break }
  }
  const last=memory.beltBlack
  memory.beltBlack=black
  if(black==null || last==null) memory.beltOffset=0
  else if(black!==last) memory.beltOffset=black===(last+1)%4 ? .75 : 0
  else memory.beltOffset=Math.max(0,memory.beltOffset-.25)
}

// Stars have eight poses per half-turn. Center each native pose in its
// hold interval so the closest pose always matches the displayed sprite.
export const starLayout=layout=>layout>=0xd232 && layout<0xd2d0
export const starTicks=[1,1,2,3,4,6,8]
// The 1P course card uses two small tile maps and the game logo
// at the bottom right. It has its own actor tasks and no course map.
export function courseIntro({registers:r,oam}) {
  return r[7]===0x50 && r[8]===0x58 && r[9]===0x3c && r[0]<=15 &&
    word(oam,2)===0x39a0 && oam[0]===232 && oam[1]===194
}

// Last tick of each rail animation command, indexed by script pointer.
// The countdown freezes with the game and survives skipped draws.
const railEndTick={
  0x8edc:0, 0x8f46:1, 0x8f51:2, 0x8f5c:7, 0x8f67:10, 0x8f72:12, 0x8f7d:13
}

function trackObjects({displayRam,ram,rom,registers,stars,railHits}) {
  const data=displayRam ?? ram
  if(registers[7]!==0x51 || registers[0]&0x80) {
    stars.clear()
    railHits.clear()
    return
  }
  for(let slot=0;slot<128;slot+=2) {
    const task=word(data,0x4e1c+slot)
    // A rail task stores the segment's screen anchor, not the contact.
    // Keep the players' subpixel positions from its first simulation
    // tick, even if the renderer skips that tick or redraws it.
    if(task===0x46 || task===0x47) {
      const x=signed(data,0x5f1c+slot), y=signed(data,0x5f9c+slot)
      let hit=railHits.get(slot)
      if(hit?.x!==x || hit.y!==y) {
        const players=[]
        const active=word(data,0x1803)&2
        for(const i of [active,active^2]) if(signed(data,0x87e+i)>=0) {
          players.push([fixed(data,0xd8aa+i,0xd8ae+i),fixed(data,0xd8b2+i,0xd8b6+i)])
        }
        hit={x,y,players}
        railHits.set(slot,hit)
      }
      const end=railEndTick[word(data,0x4f9c+slot)]
      hit.tick=end===undefined ? null : end-word(data,0x529c+slot)
    } else railHits.delete(slot)
    const table=word(data,0x5e1c+slot)
    const phase=word(data,0x5d9c+slot)
    if(task!==0x49 || table<0x8000 || phase>=8 ||
        !starLayout(spritePointer(rom,word(rom,0x40000+table+phase*2)))) {
      stars.delete(slot)
      continue
    }
    const ticks=starTicks[word(data,0x569c+slot)] ?? 8
    const left=word(data,0x579c+slot)
    const direction=signed(data,0x581c+slot)
    const pose=phase+direction*((ticks+1)/2-left)/ticks
    const star=stars.get(slot)
    if(!star) {
      stars.set(slot,{pose,target:pose})
    } else if(star.target!==pose) {
      // A speed change can skip a native pose or reset its timer.
      // Integrate angular velocity without snapping to that new phase.
      star.pose=(star.pose+direction/ticks+16)%16
      star.target=pose
    }
  }
}

export async function boot(factory, rom, save, sampleRate = 48000) {
  if (!validSize(rom.length)) throw new Error(romError)
  if (headerSize(rom.length)) rom = rom.subarray(512)
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', rom))
  const digest=Array.from(hash, b => b.toString(16).padStart(2, '0')).join('')
  const layoutView=digest===ROM_HASH ? {rom} : detectLayout(rom)
  if (typeof save==='function') save=save(digest)

  const core = await factory()
  // This Snes9x build mixes against a nominal 32 kHz input, but its APU
  // produces about 32,090 samples per NTSC second. Compensate in the
  // core's resampler so playback stays in sync without retiming the game.
  const mixerRate = Math.round(sampleRate * 32000 / 32090)
  if (!core._s9xwasm_setup(mixerRate, 0, 2)) throw new Error('Could not initialize Snes9x.')
  const ptr = core._malloc(rom.length)
  core.HEAPU8.set(rom, ptr)
  const loaded = core._s9xwasm_load_rom(ptr, rom.length)
  core._free(ptr)
  if (!loaded || core._s9xwasm_sram_size() !== 8192) throw new Error('Unexpected Snes9x build or memory layout.')

  const heap = core.HEAPU8
  const sram = heap.subarray(core._s9xwasm_sram_ptr(), core._s9xwasm_sram_ptr() + core._s9xwasm_sram_size())
  if (save?.length === sram.length) sram.set(save)
  const memory = { rom:layoutView.rom, scrollHistory:new Int16Array(14), scrollMap:-1 }
  for (const [name, [address, length]] of Object.entries(layout))
    memory[name] = heap.subarray(address, address + length)
  const nativeRam=memory.ram
  if (layoutView.update) memory.ram=new Uint8Array(nativeRam.length)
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
  // Trails and takeoff bursts outlive the frame that emitted them.
  // Retain their possible origins in simulation time, not render time.
  const trail = memory.trail = []
  memory.stars = new Map()
  memory.railHits = new Map()
  function trackSprites() {
    const {ram,oam,registers} = memory
    memory.spriteRam = memory.displayRam = undefined
    if (registers[7] !== 0x51 || registers[0] & 0x80) {
      spriteMap = -1
      trail.length = 0
      return
    }
    const map = word(ram,0xabb2)
    const player = word(ram,0x1803)&2
    if (map!==memory.scrollMap || player!==trail[0]?.player) trail.length=0
    const x=signed(ram,0x91e+player), y=signed(ram,0x93e+player)
    if (trail[0]?.x!==x || trail[0].y!==y) {
      trail.unshift({player,x,y,u:fixed(ram,0xd8aa+player,0xd8ae+player),
        v:fixed(ram,0xd8b2+player,0xd8b6+player),z:fixed(ram,0xd8ba+player,0xd8be+player)})
      if (trail.length>48) trail.pop()
    }
    // The final animated frame can reach OAM as the queue empties,
    // one tick before the aiming flag. Its enemy tiles can differ
    // while the same status portrait is still on screen.
    const busy = ram[0x4b] & 1
    if (busy || !spriteBuckets.some(base=>word(ram,base+0x180))) {
      const portrait=word(oam,2)===0x33a6 && word(oam,14)===0x33a0 &&
        word(oam,0)===word(spriteOam,0) && word(spriteOam,2)===0x33a6
      if (spriteMap===map && (busy || portrait || oam.every((b,i)=>b===spriteOam[i])))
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
    memory, sram, digest, hz: core._s9xwasm_framerate_micro() / 1e6,
    saveState() {
      const ptr=core._s9xwasm_state_save()
      return ptr ? heap.slice(ptr,ptr+core._s9xwasm_state_size()) : null
    },
    loadState(bytes) {
      if (bytes.length!==core._s9xwasm_state_size()) return false
      const ptr=core._s9xwasm_state_save()
      if (!ptr) return false
      heap.set(bytes,ptr)
      return !!core._s9xwasm_state_load(ptr,bytes.length)
    },
    step(one = 0, two = 0, skipVideo = false) {
      core._s9xwasm_input(0, one)
      core._s9xwasm_input(1, two)
      core._s9xwasm_skip_render(+skipVideo)
      const count = core._s9xwasm_exec()
      layoutView.update?.(nativeRam,memory.ram)
      trackSprites()
      trackScroll(memory)
      trackCourse(memory)
      trackWater(memory)
      trackSpinner(memory)
      trackBelt(memory)
      trackObjects(memory)
      if (!skipVideo) {
        const video = core._s9xwasm_frame_rgba()
        memory.frame = heap.subarray(video, video + 256 * 224 * 4)
      }
      return core.HEAP16.subarray(audio >> 1, (audio >> 1) + count)
    },
  }
}

export function courseFrame({ ram, vram, registers: r, scroll, scrollMap, scrollHistory, warpStart, panStart, revealStart, revealHistory, departureY, cupTour, turn }, includeFades=false) {
  // Distinguish the streamed playfield from the intro diorama, results
  // screen, course selection and a saved level still sitting in RAM.
  if ((r[5] & 0x37) !== 1 || r[7] !== 0x51 || r[8] !== 0x59 || r[11] ||
      !((r[0x2c] | r[0x2d]) & 2) || (r[6] & 0xf0)) return null
  // The 3D view stays active throughout both fades. Black and forced
  // blank still separate the course from the menus and scorecard.
  if (r[0]!==15 && (!includeFades || r[0]===0 || r[0]>15)) return null
  // On the last hole the stars replace BG3 behind the still playable
  // map several seconds before the results screen covers it.
  const starSky=word(vram,0x7800)===0x1941 && word(vram,0x7802)===0x1942 &&
    word(vram,0x7840)===0x1943
  const finale=!ram[0x17ff] && word(ram,0x6a62)===1 && word(ram,0x6a02)===0
  if (starSky && !finale) return null
  if (finale && (word(vram,0x7800)&0xdfff)===0x1547) return null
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
    id, width, height, starSky,
    ox: signed(ram, 0x8b9c), oy: signed(ram, 0x8b9e),
    sx: unwrap(signed(ram, 0x86), word(scroll, 0)),
    sy: unwrap(signed(ram, 0x88), word(scroll, 2)) + 1,
    cameraX: scrollMap===id ? smoothScroll(scrollHistory,0) : undefined,
    cameraY: scrollMap===id ? smoothScroll(scrollHistory,1) : undefined,
    warpStart, panStart, revealStart, departureY, cupTour, turn,
    revealScroll: revealStart && [smoothScroll(revealHistory,0),smoothScroll(revealHistory,1)],
    // The boss changes BG3 scroll during the scan. The value left at
    // frame end can jump by half a map during impacts. Keep the clouds
    // at their resting offset when drawing a single full-screen layer.
    skyX: word(scroll, 24) & 255, skyY: id===184 ? 1 : (word(scroll, 26) + 1) & 255,
  }
}
