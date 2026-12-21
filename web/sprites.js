// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { spritePointer, signed, word, fixed, spriteBuckets, starLayout, starTicks } from './console.js'
import { arenaPoint, ball, project, STEP, warpExit } from './terrain.js'
import { isWarp, poolFrozen, poolSurface, recessAt, shadowHeight } from './obstacles.js'

// Mirror the native draw queue, including dynamic layouts the game writes
// to WRAM. A layout is a group of OBJ tiles anchored at one draw position.
function expand({rom, ram}, layout) {
  const pieces = []
  for (let i = 0; layout && i < 64; ++i) {
    const data = layout < 0x2000 ? ram : rom
    const at = layout < 0x2000 ? layout : 0x40000 + layout
    if (data[at] === 0x80) { layout = spritePointer(rom,word(data, at + 1)); continue }
    if (data[at] === 0x7e) { layout += 3; continue } // priority override
    const flags = data[at + 4]
    pieces.push({
      x: data[at + 3] << 24 >> 24, y: data[at] << 24 >> 24,
      tile: word(data, at + 1), size: flags & 1 ? 16 : 8,
    })
    if (flags & 128) return pieces
    layout += 5
  }
  return []
}

function queued(ram) {
  const result = []
  for (const [bucket,base] of spriteBuckets.entries()) {
    const count = Math.min(128, word(ram, base + 0x180))
    for (let i = base; i < base + count; i += 2) {
      result.push({ bucket, layout: word(ram, i), x: signed(ram, i+128), y: signed(ram, i+256) })
    }
  }
  return result
}

// The standing animation has five views, each with three stepping frames.
// The cartridge mirrors three of those views for the other directions.
const standingStart = 0x6dbac
const frameBytes = 9 * 32
// First degree of each standing pose, measured by stepping aim one
// degree at a time. Zero is down-right. The rear diagonal artwork
// faces up-left before mirroring, unlike the front diagonal.
const poses = [
  {start:0,   frame:6,  flip:false},
  {start:17,  frame:0,  flip:false},
  {start:63,  frame:6,  flip:true},
  {start:107, frame:12, flip:true},
  {start:153, frame:9,  flip:false},
  {start:197, frame:3,  flip:false},
  {start:243, frame:9,  flip:true},
  {start:287, frame:12, flip:false},
  {start:333, frame:6,  flip:false},
]

function standingFrame(rom,vram,at) {
  // These OBJ slots also hold rolling, ability and cutscene animations.
  // Replace only a verified standing frame and preserve its step phase.
  for (let i=0;i<15;i++) {
    const start = standingStart+i*frameBytes
    let j=0
    while (j<frameBytes && vram[at+j]===rom[start+j]) j++
    if (j===frameBytes) return i
  }
  return -1
}

// Native directions run from +u toward +v. The ramp selector instead
// numbers the four axial slopes first, then the four diagonal slopes.
const ramps = [4,8,1,5,2,6,3,7]
const pilotPhases = [39,40,35,35,35,36,37,38]
const saucer = [0,1,0,3,4,2,0,0,1]
const saucerArt = [0,2,2,4,4,1,3,7,3]
const saucerFrames = [1,1,1,4,4,1,1,3,1]
const frozenArt = [0,2,2,4,4,1,3,5,3]
const groundedArt = [0,2,8,6,4,1,7,5,3]
const mirroredRamp = [0,2,1,4,3,5,8,7,6]
const saucerBases = [0xa53c,0xa5e1]
function isSaucer(layout) {
  return layout>=0xa53c && layout<=0xa665 && (layout-0xa53c)%0x21===0
}

// Abilities reuse the same two OBJ rows. Only substitute a pose when
// both rows match its cartridge art, including the animation subframe.
// This also protects transitions where the next action is already in RAM.
function rotateAbility(view,memory,item,player,at) {
  const {ram,rom,yaw}=view
  const table=player ? 0x492f3 : 0x49295
  const layout=phase=>spritePointer(rom,word(rom,table+phase*2))
  const dir=word(ram,0xd75e+player)
  const turn=Math.round(yaw/22.5)
  const eighths=Math.round(yaw/45)
  const facing=(dir-turn)&15
  const slope=dir>0 && dir<=8 ? ramps[(ramps.indexOf(dir)-eighths)&7] : 0
  function replace(from,to,top,bottom) {
    if (from<0 || to<0 || from+top+bottom>rom.length || to+top+bottom>rom.length) return false
    for (let i=0;i<top+bottom;i++)
      if (memory.vram[at+i+(i<top ? 0 : 512-top)]!==rom[from+i]) return false
    if (from!==to) {
      if (view.vram===memory.vram) view.vram=memory.vram.slice()
      view.vram.set(rom.subarray(to,to+top),at)
      view.vram.set(rom.subarray(to+top,to+top+bottom),at+512)
    }
    return true
  }
  if (isSaucer(item.layout)) {
    // Bank the hull independently of the pilot. The steeper slopes
    // animate through several frames while the saucer glides over them.
    const base=saucerBases[player/2]
    if (!slope || slope===dir || item.layout!==base+saucer[dir]*0x21) return
    for (let i=0;i<saucerFrames[dir];i++) {
      const art=d=>0x7b6c4+(saucerArt[d]+i%saucerFrames[d])*288
      if (replace(art(dir),art(slope),160,128)) {
        item.layout=base+saucer[slope]*0x21
        break
      }
    }
    return
  }
  const phase=word(ram,0xb7e+player)
  if (phase>40 || item.layout!==layout(phase)) return
  if (phase>=35) {
    // Three rear headings share the same blank face. Keep the actual
    // heading so turning the camera can reveal the correct side.
    // The steering register can already contain the next tick's turn.
    const heading=word(ram,0xd75a+player)
    let shown=heading
    if (pilotPhases[heading]!==phase)
      shown=phase===35 ? 3 : pilotPhases.indexOf(phase)
    item.layout=layout(pilotPhases[(shown-eighths)&7])
    return
  }
  if (phase>=2 && phase<=5 && dir<=8) {
    // Stone and Needle mirror the entire sprite, including its incline.
    const needle=phase>=4, flip=phase&1
    const angle=word(ram,0xd9da)
    const left=a=>a>=136 && a<316
    const mirror=player===(word(ram,0x1803)&2) && angle<360 && left(angle)===!!flip
      ? +left(((angle-yaw)%360+360)%360) : flip ^ (Math.cos(yaw*Math.PI/180)<0)
    const size=needle ? 256 : 192
    function art(d,m) {
      const index=m ? mirroredRamp[d] : d
      return (needle ? 0x6a625 : 0x78eb9)+2*size*groundedArt[index]
    }
    if (replace(art(dir,flip),art(slope,mirror),size,size) ||
        (dir && replace(art(0,flip),art(0,mirror),size,size)))
      item.layout=layout((phase&~1)+mirror)
    return
  }
  if (phase===13 || phase===14) {
    // Tornado alternates the vortex with eight views of the spinning
    // player. Rotate only those views, leaving the vortex timing intact.
    const art=i=>0x80300+Math.min(i,8-i)*384
    for (let i=0;i<=4;i++) {
      const rotated=((phase===13 ? i : -i)+eighths)&7
      if (replace(art(i),art(rotated),192,192)) {
        item.layout=layout(rotated>4 ? 14 : 13)
        return
      }
    }
    return
  }
  if (phase>=15 && phase<=18 && slope && slope!==dir) {
    // Freeze alternates two frames on each bank. The VRAM upload
    // and the layout change are not always on the same tick.
    for (let i=0;i<2;i++) {
      const art=d=>0x74e91+(2*frozenArt[d]+i)*320
      if (replace(art(dir),art(slope),160,160)) {
        item.layout=layout(15+((phase-15)&1)+(slope===2 || slope===3 ? 2 : 0))
        return
      }
    }
    return
  }
  if (dir>=16 || dir===facing) return
  // Fold the 16 travel headings onto the nine unique views. Preserve
  // the animation frame within each view, including mirrored poses.
  const index=d=>Math.abs(((d+2)&15)-8)
  const mirror=d=>d>=7 && d<=13
  if (phase===6 || phase===7) {
    // Parasol has separate opening, gliding and tumbling sequences.
    // Keep the canopy attached to the hand selected by the new view.
    const canopy=view.items.find(o=>o.layout===0xa144 || o.layout===0xa165)
    if (canopy && player===(word(ram,0x1803)&2)) {
      for (const [base,offsets] of [[0x7db64,0x2b6dc],[0x7dc84,0x2b3ff],[0x5f5d3,0x2b5d9]]) {
        const tumble=base===0x5f5d3
        // Opening and gliding are interleaved in each pair of frames.
        const art=d=>base+(8-index(tumble ? d : d&14))*288
        if (!replace(art(dir),art(facing),160,128)) continue
        const anchor=d=>offsets+4*(tumble ? d : d>>1)
        canopy.x+=signed(rom,anchor(facing))-signed(rom,anchor(dir))
        canopy.y+=signed(rom,anchor(facing)+2)-signed(rom,anchor(dir)+2)
        item.layout=layout(mirror(tumble ? facing : facing&14)?7:6)
        return
      }
    }
    // Airborne poses and their six-frame follow-through.
    for (let i=0;i<7;i++) {
      const art=d=>0x50000+(7*index(d)+i)*320
      if (replace(art(dir),art(facing),160,160)) {
        item.layout=layout(mirror(facing)?7:6)
        return
      }
    }
    // Rolling frames share the first (round) drawing on opposite
    // headings. The other two contain a directional motion streak.
    for (let i=0;i<3;i++) {
      function art(d) {
        const k=index(d)
        const frame=k<=4 ? 3*k+i : i===0 ? 3*(8-k) : 15+2*(k-5)+i-1
        return 0x61a98+frame*288
      }
      if (replace(art(dir),art(facing),160,128)) {
        const flip=i===0 ? (facing+1)%8<3 : mirror(facing)
        item.layout=layout(flip ? 7 : 6)
        return
      }
    }
  }
  if (phase>=9 && phase<=12) {
    // Burning shares its final flash between all headings.
    for (let i=0;i<3;i++) {
      const art=d=>i===2 ? 0x5baab : 0x59fab+(2*index(d)+i)*384
      if (replace(art(dir),art(facing),192,192)) {
        item.layout=layout(9+((phase-9)&1)+(mirror(facing)?2:0))
        break
      }
    }
  }
}

// The player draw routine clips outside the native viewport plus a
// margin. Its object slots still contain the exact animation frame,
// including Stone and the waiting player's pose. Shadows have their
// own slots and can be culled independently.
function recoverPlayers(items,ram,rom) {
  for (const [slot,table] of [0x9295,0x92f3,0x9351,0x9365].entries()) {
    const i=slot*2, shadow=slot>=2
    const phase=word(ram,0xb7e+i)
    if (word(ram,0x87e+i)!==slot || word(ram,0xb9e+i)!==table ||
        word(ram,0xbbe+i)!==0x89 || phase>=(shadow ? 10 : 47) ||
        word(ram,0x6a3e+(i&2))) continue
    const x=signed(ram,0x91e+i)-signed(ram,0x86)
    const y=signed(ram,0x93e+i)-signed(ram,0x88)
    if (x>=-24 && x<296 && y>=-24 && y<280) continue
    const layout=spritePointer(rom,word(rom,0x40000+table+2*phase))
    if (!items.some(o=>o.layout===layout && o.x===x && o.y===y))
      items.push({bucket:word(ram,0xb1e+i),layout,x,y})
  }
}

// The arena stays visible beyond the native camera's sprite cutoff.
// Both mini Dedede tasks retain their current layout while offscreen.
function recoverMiniDededes(items,ram) {
  for (let slot=0;slot<128;slot+=2) {
    const task=word(ram,0x4e1c+slot)
    if (task!==0xdc && task!==0xdd) continue
    const layout=word(ram,0x5e1c+slot)
    if (layout<0xc685 || layout>0xc7f7) continue
    const x=signed(ram,0x5f1c+slot)-signed(ram,0x86)
    const y=signed(ram,0x5f9c+slot)-signed(ram,0x88)
    if (x>=-24 && x<296 && y>=-24 && y<280) continue
    if (!items.some(o=>o.layout===layout && o.x===x && o.y===y))
      items.push({bucket:word(ram,0x5e9c+slot),layout,x,y})
  }
}

export function spriteView(memory,yaw,ram=memory.spriteRam ?? memory.ram) {
  const {rom,registers} = memory
  const items = queued(ram)
  const view={ram,rom,vram:memory.vram,items,trail:memory.trail,stars:memory.stars,railHits:memory.railHits,yaw}
  recoverPlayers(items,ram,rom)
  if (word(ram,0xabb2)===184) recoverMiniDededes(items,ram)
  const activePlayer=word(ram,0x1803)&2
  const aim=word(ram,0xd9b4)
  if (yaw) for (const item of items) {
    const hull=isSaucer(item.layout)
    if (!hull && (item.layout<0x9533 || item.layout>=0x9cf4)) continue
    const player = item.layout >= (hull ? 0xa5e1 : 0x9933) ? 2 : 0
    const layout = player ? 0x9933 : 0x9533
    const at = ((registers[1]&7)*0x4000 + (player ? 0x1e0 : 0x1c0)*32) & 0xffff
    if (item.layout !== layout && item.layout !== layout+0x30) {
      rotateAbility(view,memory,item,player,at)
      continue
    }
    const frame = standingFrame(rom,memory.vram,at)
    if (frame < 0) continue
    const active = player === activePlayer
    // Touchdown reuses the front standing pose before the cartridge
    // assigns an aim. Keep it facing the viewer until that first turn.
    if (active && aim===0xffff && frame<3) continue
    // For a waiting player, rotate their own displayed pose instead.
    let heading = -aim
    if (!active || aim >= 360) {
      const base = frame - frame%3
      const flip = item.layout !== layout && base !== 0 && base !== 3
      heading = 45 * poses.findIndex(p=>p.frame===base && p.flip===flip)
    }
    const angle = ((heading + Math.round(yaw))%360 + 360)%360
    const pose = poses.findLast(p=>p.start<=angle)
    item.layout = layout + (pose.flip ? 0x30 : 0)
    const start = standingStart + (pose.frame+frame%3)*frameBytes
    if (view.vram === memory.vram) view.vram = memory.vram.slice()
    view.vram.set(rom.subarray(start,start+frameBytes),at)
  }
  return view
}

// The tee task progresses through three dust layouts before the panel.
// It persists even when the original camera culls the finished sprite.
export function teeVisible({ram,items}) {
  if (items.some(item=>item.layout===0xb84b)) return true
  for (let slot=0;slot<128;slot+=2)
    if (word(ram,0x4e1c+slot)===0x6c && word(ram,0x5e1c+slot)===0xb2fd &&
        word(ram,0x5d9c+slot)===3) return true
  return false
}

// Lightning and its sparks are independent tasks. Match by the parent
// slot, even when two clouds overlap or the native camera culls the bolt.
function cloudEffects({ram,rom},actor) {
  const parts=[]
  for (let slot=0;slot<128;slot+=2) {
    const type=word(ram,0x4e1c+slot)
    if (type<0x54 || type>0x5b || word(ram,0x579c+slot)!==actor.slot) continue
    const x=signed(ram,0x5f1c+slot), y=signed(ram,0x5f9c+slot)
    if (type===0x54) {
      for (const addr of [0x541c,0x561c]) {
        const layout=spritePointer(rom,word(ram,addr+slot))
        if (layout>=0xe92e && layout<=0xe9bb) parts.push({x,y,layout})
      }
    } else {
      const phase=word(ram,0x5d9c+slot)
      if (phase<2) parts.push({x,y,layout:spritePointer(rom,word(rom,0x4ccdd+2*phase))})
    }
  }
  return parts
}

// Registry objects are referenced to the far corner. Their art convention
// offsets the visual center by half a cell on each axis.
export function courseObjects({ram,rom,stars,yaw=0}, field, terrain) {
  const list = []
  for (let i = 0; i < 64 && word(ram, 0xb4b8+i) !== 65535; i+=2) {
    let slot = word(ram, 0xb4f8+i)
    // A struck tree is unlinked from collision immediately. Its task
    // keeps drawing the breakup at the same root for another 44 ticks.
    if (slot===65535 && word(ram,0xb4b8+i)===2) {
      for (let k=0;k<128;k+=2) {
        if (word(ram,0x4e1c+k)===0x48 && word(ram,0x5e1c+k)===0xcc27 &&
            word(ram,0x5f1c+k)===word(ram,0xb638+i) &&
            word(ram,0x5f9c+k)===word(ram,0xb678+i)) {
          slot=k
          break
        }
      }
    }
    if (slot >= 128 || signed(ram, 0x4e1c+slot) < 0) continue
    const u = word(ram, 0xb538+i), v = word(ram, 0xb578+i)
    if (u >= field.width || v >= field.height) continue
    const z = fixed(ram, 0xb5b8+i, 0xb5f8+i) * 65536 / STEP
    const actor = {
      anchor: [u+.5, v+.5, z], x: signed(ram, 0xb638+i), y: signed(ram, 0xb678+i),
      type: word(ram, 0x4e1c+slot), slot, seen: false,
    }
    if (actor.type===0x48) {
      actor.anchor[2]=terrain.sample(u+.5,v+.5) ?? z
      const phase=word(ram,0x5d9c+slot)
      if (word(ram,0x5e1c+slot)===0xcc27 && phase<11)
        actor.layout=spritePointer(rom,word(rom,0x4cc27+2*phase))
      else actor.shadow=actor.anchor
    }
    // Gordos and storm clouds use centered coordinates. Read their
    // tasks even when the original viewport omits both sprite layers.
    const gordo = actor.type===0x4c || actor.type===0x4d
    const cloud = actor.type>=0x51 && actor.type<=0x53
    if (gordo || cloud) {
      const table=word(ram,0x5e1c+slot), phase=word(ram,0x5d9c+slot)
      if (table<0xcc47 || table>0xccd3 || phase>=12) continue
      actor.layout=spritePointer(rom,word(rom,0x40000+table+2*phase))
      actor.x=signed(ram,0x5f1c+slot)
      actor.y=signed(ram,0x5f9c+slot)
      actor.centered=true
      if (gordo) {
        // A patrol can leave its spawn cell. The collision task holds
        // the moving center in the same fixed-point units as the ball.
        const x=fixed(ram,0x581c+slot,0x589c+slot)
        const y=fixed(ram,0x591c+slot,0x599c+slot)
        const h=fixed(ram,0x5a1c+slot,0x5a9c+slot)*65536/STEP
        const bob=actor.type===0x4d
        const timer=word(ram,0x529c+slot)
        const direction=word(ram,0x549c+slot) ? -1 : 1
        // A bob has 22 steps, normally nine ticks apiece. Special
        // sequences freeze the timer above its normal range.
        const fraction=timer<=8 ? (8-timer)/9 : 0
        const rise=bob ? Math.max(0,Math.min(11,phase+direction*fraction)) : 0
        actor.anchor=[x,y,h+rise/8]
        actor.lift=bob ? 2*phase : 0 // cancel the lift baked into the tiles
        actor.shadow=[x,y,terrain.sample(x,y) ?? h]
        actor.radius=10-5*rise/11
        actor.shadowLayout=[0xe241,0xe258,0xe260][bob ? word(ram,0x559c+slot) : 2]
      } else {
        const floor=terrain.sample(u+.5,v+.5) ?? z
        actor.shadow=[u+.5,v+.5,floor]
        actor.shadowLayout=word(ram,0x551c+slot) ? 0xe921 : 0
        // During a strike keep the native four-tick pulse. The timer
        // peaks halfway between flashes. HD retains 40% at that trough.
        if (actor.shadowLayout) actor.radius=16
        else if (word(ram,0x549c+slot)===2) {
          actor.radius=16
          actor.shadowOpacity=word(ram,0x529c+slot) ? .4 : .7
        }
        // The center of the body sits 32 native pixels above the
        // strike point. Leave the two-pixel bob in its animation.
        actor.lift=32
        actor.anchor[2]=floor+actor.lift/16
        actor.effects=cloudEffects({ram,rom},actor)
      }
    }
    if (actor.type === 0x49) {
      const phase = word(ram,0x5d9c+slot), table = word(ram,0x5e1c+slot)
      // The last flyer loses its body layout while the flash descends.
      // Its ground shadow stays active until the cup replaces the task.
      actor.forming=i===word(ram,0x6a0a)
      actor.falling=actor.forming && phase===0xffff && !!word(ram,0x6a8c)
      if (table >= 0x8000 && (phase < 512 || actor.falling)) {
        // The registry gives the reference level. The task's draw Y
        // includes both the ramp correction and the current takeoff
        // animation. One vertical step spans 16 native screen pixels.
        const drawY = signed(ram,0x5f9c+slot)
        const floor = terrain.sample(u+.5,v+.5) ?? z
        if (!actor.falling) actor.layout = spritePointer(rom,word(rom,0x40000+table+phase*2))
        if (starLayout(actor.layout)) {
          const star=stars?.get(slot)
          const pose=star?.pose ?? phase
          actor.spin=pose*Math.PI/8
          // Rotate the stepped sprite with the same world axis as the mesh.
          if (yaw) actor.rotated=spritePointer(rom,word(rom,0x40000+table+2*(Math.round((star?.target??phase)+yaw/22.5)&7)))
        }
        actor.shadow = [u+.5,v+.5,floor]
        actor.shadowY = actor.y + 16*(z-floor)
        actor.anchor[2] += (actor.y-drawY)/16
        actor.y = drawY
      }
    }
    if (isCup(actor)) actor.twins=cupStars(ram,rom,actor)
    list.push(actor)
  }
  return list
}

// The last enemy becomes the opening, even when the PPU has culled its
// sprites. The four dither patterns in the center tile reveal the rim
// independently of the spinning effect above it.
// The two ramp directions have separate base, rim and capture layouts.
const rampCup = layout=>layout===0xd540 || layout===0xd58b
const isCup = actor=>actor.layout===0xd36f || rampCup(actor.layout)
const cupRim = layout=>layout===0xd374 || layout===0xd54f || layout===0xd59a
const lipMask = layout=>layout===0xd3c9 || layout===0xd4b4 || layout===0xd4d2
const cupMask = layout=>layout===0xd39c || layout===0xd568 || layout===0xd5b3

// The two-player cup owns a separate task. Two individual sprites
// emerge, then one combined layout orbits the opening. Its X coordinate
// is the left star's starting position, six pixels left of the cup.
function cupStars(ram,rom,cup) {
  if (word(ram,0x69fe)!==cup.slot) return
  for (let s=0;s<128;s+=2) {
    if (word(ram,0x4e1c+s)!==0x61) continue
    const table=word(ram,0x5e1c+s), phase=word(ram,0x5d9c+s)
    if (table<0xc865 || table>=0xc925 || phase>=8) continue
    const launch=table<=0xc885
    const layout=spritePointer(rom,word(rom,0x40000+table+2*phase))
    const dy=signed(ram,0x5f9c+s)-cup.y
    const radius=launch ? cup.x-signed(ram,0x5f1c+s) : 6
    // After scoring the pair switches to individual player-colored
    // layouts. The task drives a short hop, then drops both through
    // the opening. The orbit timer is stale during this script.
    if (table<0xc885) {
      return {layout,dy,radius,launch,falling:true,angle:phase*Math.PI/8,
        ink:table===0xc865 ? 157 : 173}
    }
    const ink=table<0xc8c5 ? 189 : table<0xc8f5 ? 157 : 173
    const left=word(ram,0x559c+s)
    let angle
    if (left) {
      const ticks=starTicks[word(ram,0x549c+s)] ?? 8
      // A one-tick handoff precedes the regular eight-tick cycle.
      const handoff=ticks===8 && word(ram,0x551c+s)===1
      angle=handoff ? phase : phase+signed(ram,0x561c+s)*((ticks+1)/2-left)/ticks
    } else {
      // The scripted bounce uses a zero-based wait counter and
      // decelerates from two to four ticks just before settling.
      const step=word(ram,0x4f9c+s)
      const ticks=step>=0xd82a && step<=0xd840 ? 4 : 2
      const remaining=word(ram,0x529c+s)
      angle=phase+(launch ? -1 : 1)*((ticks-1)/2-remaining)/ticks
      // The opening hold lasts four ticks. Both tables also show the
      // edge-on pose, so split it across the launch and the first orbit.
      if (launch && phase===2) angle=2+(step===0xd956 ? -1.5 : remaining-.5)/4
      if (launch && phase===4) angle=4+(remaining+.5)/4
      if (step===0xd7e1) angle=(1.5-remaining)/4
    }
    return {layout,dy,radius,ink,launch,angle:angle*Math.PI/8}
  }
}
export function cupState(actors,vram) {
  const opening=actors.find(isCup)
  const center=opening?.shadow
  if (!center) return
  if (rampCup(opening.layout)) {
    // A ramp uses a skewed mask. The flat cup's three sample bits
    // can all be empty in its first two stages. Count covered pixels
    // in the fullest 8x8 tile instead, independent of slope direction.
    let density=0
    for (let tile=0xe000;tile<0xe100;tile+=32) {
      let count=0
      for (let i=tile;i<tile+16;i+=2) {
        let bits=vram[i]|vram[i+1]|vram[i+16]|vram[i+17]
        while (bits) { bits&=bits-1; count++ }
      }
      density=Math.max(density,count)
    }
    return [...center,density<10 ? 0 : density<32 ? .25 : density<48 ? .5 : density<59 ? .75 : 1]
  }
  const phase=vram[0xe042] ? (vram[0xe044] ? 4 : 3) :
    vram[0xe044] ? (vram[0xe046] ? 2 : 1) : 0
  return [...center,phase/4]
}

// Identify individual OBJ pieces, including the mirrored halves of a
// single shadow. Keep outlines, feet and other pieces of the same sprite.
function shadowPiece(tile,side) {
  const attr = tile & 0x3fff
  if (side===16) return attr===0x3188 || attr===0x318a || attr===0x318c ||
    attr===0x318e || attr===0x374e
  return attr===0x306d || attr===0x3008 || attr===0x3609
}

// The warp animation can be drawing the player at the destination
// while physics still reports the entrance. Use the same world point
// for the visible body and its shadow on either end of the pan.
function playerAnchor(ram,field,terrain,i,hd) {
  const x=signed(ram,0x91e+i), y=signed(ram,0x93e+i)
  let anchor=ball(ram,i)
  const exit=i===(word(ram,0x1803)&2) && warpExit(ram,terrain)
  if (exit) {
    const [ex,ey]=project(field,exit)
    if (Math.abs(ex-x)<=1 && Math.abs(ey-y)<=1) anchor=exit
  }
  const [u,v,h]=anchor
  let shadowZ=hd ? terrain.sample(u,v) : undefined
  if (shadowZ!=null) {
    const drop=recessAt(ram,terrain,u,v)
    // A rolling ball can differ from a ramp by a fraction of a pixel.
    // Leave flight alone while the shadow follows the bed underneath.
    if (drop && Math.abs(h-shadowZ)<1/16) anchor=[u,v,h-drop]
    shadowZ=shadowHeight(ram,terrain,u,v,shadowZ-drop)
  }
  return {anchor,shadowZ,x,y,base:i ? 0x9933 : 0x9533}
}

// Continuous ramps use a circle in the surface. Only switch to a
// downward projection if the footprint actually crosses a height break.
function ledgeCeiling(terrain,u,v,height,reach) {
  const own=terrain.cell(u,v)
  const a=Math.floor(u), b=Math.floor(v)
  for (let y=Math.floor(v-reach);y<=v+reach;y++) for (let x=Math.floor(u-reach);x<=u+reach;x++) {
    if (x===a && y===b) continue
    const px=Math.max(x,Math.min(u,x+1)), py=Math.max(y,Math.min(v,y+1))
    if ((u-px)**2+(v-py)**2>=reach*reach) continue
    const other=terrain.cell(x,y)
    const z=own?.at(px-a,py-b) ?? 0, next=other?.at(px-x,py-y) ?? 0
    // Check the crossing before allowing any headroom. A caster on
    // the lower floor must never project up a taller wall. Once above,
    // cover the entire lip, including diagonal ramps rising along both
    // axes (at most sqrt(2) steps per cell across the footprint).
    if (z>next+.001 || (next>z+.001 && next<=height+.001))
      return Math.max(height,z)+Math.SQRT2*reach+.001
  }
  return 0
}

// A disc crossing a rail endpoint can cover two wall tiles. Decide once
// per caster and wall direction so neither tile gets a partial stripe.
function guardedEdges(ram,terrain,u,v,h,reach) {
  const floor=terrain.sample(u,v)
  if (floor==null || h>=floor+.5) return 0
  const x=Math.floor(u), y=Math.floor(v)
  const rails=(a,b)=>ram[0x7b90+b*terrain.width+a]&15
  let edges=rails(x,y)
  const dx=u-x<.5 ? -1 : 1, dy=v-y<.5 ? -1 : 1
  const cx=Math.round(u), cy=Math.round(v)
  if ((u-cx)**2+(v-cy)**2<reach*reach) {
    // Extend only collinear rails meeting this corner at the same height.
    const z=terrain.cell(x,y).at(cx-x,cy-y)
    if (terrain.cell(x+dx,y)?.at(cx-x-dx,cy-y)===z)
      edges|=rails(x+dx,y)&(dy<0 ? 1 : 4)
    if (terrain.cell(x,y+dy)?.at(cx-x,cy-y-dy)===z)
      edges|=rails(x,y+dy)&(dx<0 ? 8 : 2)
  }
  // Above the four wall bits, flag lower receivers in the 3x3 cell
  // neighborhood. Compare heights at the shared edge so a continuous
  // ramp or a flush tile past a rail endpoint keeps its shadow.
  let mask=edges
  for(const [i,j] of [[dx,0],[0,dy],[dx,dy]]) {
    const crossed=(i<0 ? 8 : i>0 ? 2 : 0)|(j<0 ? 1 : j>0 ? 4 : 0)
    if(!(edges&crossed)) continue
    const other=terrain.cell(x+i,y+j)
    if(!other) continue
    const s=(i ? cx : u)-x, t=(j ? cy : v)-y
    if(terrain.cell(x,y).at(s,t)>other.at(s-i,t-j)+.001)
      mask|=1<<(8+i+3*j)
  }
  return mask
}

// Rows 0–31 index enemies and ranges of trajectory dots by cell.
// Row 32 holds the moving discs, row 33 their ceilings, rail masks and fades.
const projectionRow=64*33*4
export class GroundShadows {
  cells = new Float32Array(64*34*4)
  players = new Float32Array(6)
  playerProjection = new Float32Array(4)

  update(view,field,terrain,actors=courseObjects(view,field,terrain),hd=true) {
    this.cells.fill(0)
    this.players.fill(-1)
    this.playerProjection.fill(0)
    for (const actor of actors) {
      if (!actor.shadow || actor.centered) continue
      const tree = actor.type===0x48
      const star = actor.spin!=null
      // Enemy frames are assembled in WRAM. Other ROM layouts in the
      // same task slot include the cup that replaces the last enemy.
      const enemy=actor.falling || (actor.layout && actor.layout<0x2000)
      if (!tree && (!hd || !(enemy || star))) continue
      const [u,v,z] = actor.shadow
      const i = 4*(Math.floor(u)+field.width*Math.floor(v))
      this.cells[i] = hd ? shadowHeight(view.ram,terrain,u,v,z) : z
      this.cells[i+1] = tree ? 12 : star ? 6 : 8
    }
    if (!hd) return
    let count=0
    const disc=([u,v,z],radius,height=z,opacity=1,guideMark=false)=>{
      if (z==null || count>=64) return
      z=shadowHeight(view.ram,terrain,u,v,z)
      const reach=radius/(32*Math.SQRT2)
      this.cells.set([u,v,z,radius],4*(2048+count))
      const projection=projectionRow+4*count
      const ceiling=ledgeCeiling(terrain,u,v,Math.max(z,height),reach)
      this.cells[projection]=ceiling
      if (guideMark && ceiling) this.cells[projection+1]=guardedEdges(view.ram,terrain,u,v,height,reach)
      this.cells[projection+3]=1-opacity
      // A disc can straddle a cell edge or a four-way corner.
      for(let y=Math.floor(v-reach);y<=v+reach;y++) for(let x=Math.floor(u-reach);x<=u+reach;x++) {
        if (!terrain.cell(x,y)) continue
        const i=4*(x+field.width*y)
        if (!this.cells[i+3]) this.cells[i+2]=count
        this.cells[i+3]=count+1
      }
      count++
    }
    // Dedede and his machine use separate landing marks. Project each
    // onto the arena so the front of the disc cannot cover their feet.
    if (field.id===184) for (const {layout,x,y} of view.items) {
      if (layout!==0xc4b9 && layout!==0xc4c8) continue
      const center=arenaPoint(field,x+signed(view.ram,0x86),y+signed(view.ram,0x88))
      disc(center,layout===0xc4b9 ? 12 : 24)
    }
    for (const actor of actors) if (actor.radius) disc(actor.shadow,actor.radius,actor.anchor[2],actor.shadowOpacity)
    for (const [item,anchor] of guide(view,field,terrain,true)) {
      // Project the animated dot itself. The native shadow can be culled
      // independently or belong to the far side of a cliff edge.
      if (item.layout>=0x8f75) continue
      const [u,v]=anchor
      disc([u,v,terrain.sample(u,v)],item.layout>=0x8f57 ? 2 : 2.75,anchor[2],1,true)
    }
    const cup=actors.find(isCup)?.shadow
    for (const i of [0,2]) {
      if (signed(view.ram,0x87e+i)<0) continue
      const {anchor:[u,v,h],base,shadowZ}=playerAnchor(view.ram,field,terrain,i,hd)
      const reach=7/(32*Math.SQRT2)
      const ceiling=ledgeCeiling(terrain,u,v,Math.max(h,shadowZ??0),reach)
      if (shadowZ==null && !ceiling) continue
      const kind=view.ram[0x8390+Math.floor(v)*field.width+Math.floor(u)]
      // The cartridge suppresses shadows on warp panels. Follow the
      // player artwork there, excluding the teleport stars and flashes.
      const onWarp=isWarp(kind)
      const first=i ? 0x9d5d : 0x9cf4, end=i ? 0x9dc6 : 0x9d5d
      // The cartridge hides the entire shadow on capture. Keep the
      // part on the rim until the ball sinks one native pixel. By then
      // the disc has cleared the rim, before the ball rocks back inside.
      const overCup=cup && Math.hypot(u-cup[0],v-cup[1])<.5 && h>=cup[2]-1/16
      // At touchdown the standing pose can precede the shadow task.
      const standingOnTee=hd && kind===0x0c && Math.abs(h-shadowZ)<1/16 &&
        view.items.some(({layout})=>layout===base || layout===base+0x30) && teeVisible(view)
      const visible=standingOnTee || view.items.some(({layout})=>onWarp || overCup || shadowZ==null
        ? layout>=base && layout<(i ? 0x9cf4 : 0x9933)
        : layout>=first && layout<end && expand(view,layout).some(p=>shadowPiece(p.tile,p.size)))
      if (visible) {
        this.players.set([u,v,shadowZ??h],i ? 3 : 0)
        this.playerProjection[i]=ceiling
        if (ceiling) this.playerProjection[i+1]=guardedEdges(view.ram,terrain,u,v,h,reach)
      }
    }
  }
}

// For a visual effect with no game-supplied world anchor, intersect its
// original projection ray with the visible surface of the height field.
function ground(field, terrain, x, y) {
  const sum = (x-field.ox)/32, diff = (y-field.oy)/16
  for (let h = terrain.maxHeight; h >= 0; h -= .125) {
    const u = (sum+diff+h)/2, v = sum-u
    const surface = terrain.sample(u,v)
    if (surface != null && surface >= h-.01) return [u,v,surface]
  }
  return [(sum+diff)/2, (sum-diff)/2, 0]
}

// A rolling prediction can run several pixels past a cliff before the
// next sample. Search within the pin head's radius for the nearest
// surface at the predicted height, including the lip of a ramp.
function pinContact(terrain,anchor) {
  const [u,v,h]=anchor
  const radius=3.5/(32*Math.SQRT2), inset=1/65536
  let best=anchor, distance=radius
  for (let y=Math.floor(v-radius);y<=v+radius;y++) for (let x=Math.floor(u-radius);x<=u+radius;x++) {
    const a=Math.max(x+inset,Math.min(u,x+1-inset))
    const b=Math.max(y+inset,Math.min(v,y+1-inset))
    const d=Math.hypot(a-u,b-v)
    if (d>distance) continue
    const z=terrain.sample(a,b)
    // The projected Y used for the flag is quantized to whole pixels.
    if (z!=null && Math.abs(z-h)<=2/16) {
      best=[a,b,z]
      distance=d
    }
  }
  return best
}

// Share the original fixed-point samples between the sprite and ground
// passes. Airborne dots, their shadows and landing flags are sorted into
// different draw buckets, so the queue order alone cannot pair them.
export function guide(view,field,terrain,hd=false) {
  const cache=hd ? 'hdGuide' : 'guide'
  if (view[cache]) return view[cache]
  const {ram,items}=view
  const result=view[cache]=new Map()
  const sx=signed(ram,0x86), sy=signed(ram,0x88)
  const dots=[], shadows=[], flags=[]
  for (const item of items) {
    if (item.layout<0x8f25 || item.layout>0x8f93) continue
    const list=item.layout<0x8f57 ? dots : item.layout<0x8f7a ? flags : shadows
    list.push({item,x:item.x+sx,y:item.y+sy})
  }
  // X is truncated, Y is subtracted from the map origin after truncation.
  // Prefer an exact match, allowing for one unit of fixed-point rounding.
  function match(list,anchor,position=anchor) {
    const [x,y]=project(field,anchor)
    let best, error=1.5
    for (const p of list) {
      // Bounces can send two different samples through the same pixel.
      if (p.paired) continue
      const d=Math.max(Math.abs(p.x+.5-x),Math.abs(p.y-.5-y))
      if (d<error) { best=p; error=d }
    }
    if (best && error<(best.error??Infinity)) {
      result.set(best.item,position)
      best.error=error
    }
    return error<=.5 ? best : null
  }
  // The queue advances one sample every five ticks. The timer reloads
  // after queueing, so 4 is the first tick of a sample and 5 the last.
  // Interpolate within this prediction only, never across changes of aim.
  const timer=word(ram,0x6af0)
  const progress=hd && timer>=1 && timer<=4 ? (5-timer)/5 : 1
  const length=Math.min(512,word(ram,0x6aee))
  const phase=(word(ram,0x6af2)-(timer===5 ? 1 : 0))&3
  function sample(i) {
    return [fixed(ram,0xb746+i,0xbb46+i),fixed(ram,0xbf46+i,0xc346+i),
      fixed(ram,0xc746+i,0xcb46+i)*65536/STEP]
  }
  const end=hd ? length*2 : 1024
  if (dots.length || shadows.length) for (let i=hd ? phase*2 : 0;i<end;i+=hd ? 8 : 2) {
    const air=sample(i), [u,v]=air
    if (!u && !v) continue
    const floor=[u,v,fixed(ram,0xcf46+i,0xd346+i)*65536/STEP]
    let position=air
    if (progress<1) {
      const start=i ? sample(i-2) : ball(ram)
      position=air.map((v,j)=>start[j]+(v-start[j])*progress)
    }
    const dot=match(dots,air,position), shadow=match(shadows,floor)
    if (dot && shadow) {
      result.set(dot.item,position)
      result.set(shadow.item,floor)
      dot.paired=shadow.paired=true
    }
  }
  if (flags.length) for (let i=0;i<6;i+=2) {
    const u=fixed(ram,0x6b0c+i,0x6b12+i), v=fixed(ram,0x6b18+i,0x6b1e+i)
    const y=signed(ram,0x8b9a)-signed(ram,0x6b00+i)
    match(flags,[u,v,u-v-(y-field.oy)/16])
  }
  for (const {item,x,y} of [...dots,...shadows,...flags])
    if (!result.has(item)) result.set(item,ground(field,terrain,x,y))
  if (hd) for (const {item} of flags)
    if (item.layout<0x8f75) result.set(item,pinContact(terrain,result.get(item)))
  return result
}

export function billboards(memory, field, terrain, hd=false, actors=courseObjects(memory,field,terrain)) {
  const {ram} = memory
  const sx = signed(ram,0x86), sy = signed(ram,0x88)
  const items = memory.items ?? queued(ram)
  const opening = actors.find(isCup)
  const forming = opening ?? actors.find(a=>a.forming)
  const cup = hd && opening?.shadow
  const players = [0,2].filter(i => signed(ram,0x87e+i)>=0)
    .map(i=>playerAnchor(ram,field,terrain,i,hd))
  const current=players.find(p=>p.base===(word(ram,0x1803)&2 ? 0x9933 : 0x9533))
  const masked=items.some(o=>lipMask(o.layout))
  const ufo=items.some(o=>isSaucer(o.layout))
  const pilotBase=current?.base===0x9933 ? 0x9bce : 0x980d
  const result = []
  const path=guide(memory.items ? memory : {ram,items},field,terrain,hd)
  function append(item, anchor, dx = 0, dy = 0, face = 0) {
    if (hd && starLayout(item.layout)) return
    // Both the animated face and the trunk share the tree's root pivot.
    if (item.layout>=0xccf0 && item.layout<=0xcd2c) face=-3
    // Tee, cup, grounded shadows. Their offsets describe a horizontal
    // footprint in the original 2:1 projection, not billboard height.
    const flat = item.layout === 0xb84b || item.layout === 0xecf6 ||
      (field.id===184 && (item.layout===0xc4b9 || item.layout===0xc4c8)) ||
      (item.layout>=0xe241 && item.layout<=0xe260) || item.layout===0xe921 ||
      isCup(item) || cupRim(item.layout) ||
      (item.layout >= 0x9cf4 && item.layout <= 0x9da0)
    for (const part of expand(memory,item.layout)) {
      const shadow=shadowPiece(part.tile,part.size)
      if (hd && shadow) continue
      result.push([...(anchor ?? [item.x,item.y,0]), !anchor ? 1 : flat ? 2 : face,
        part.x+dx,part.y+dy,part.tile+(shadow ? 65536 : 0),part.size])
    }
  }
  function enemyShadow(actor) {
    actor.shadowSeen = true
    if (hd) return
    // Use the round shadow on the actual ground plane. The other
    // two native layouts already have a ramp skew baked into them.
    const [u,v] = actor.shadow
    const cell = terrain.cell(u,v)
    const du = cell ? cell.heights[1]-cell.heights[0] : 0
    const dv = cell ? cell.heights[3]-cell.heights[0] : 0
    const face = du>0 ? 3 : du<0 ? 4 : dv>0 ? 5 : dv<0 ? 6 : 2
    for (const part of expand(memory,0xecf6))
      result.push([...actor.shadow,face,part.x,part.y,part.tile+65536,part.size])
  }
  function drawCentered(actor) {
    append(actor,actor.anchor,0,actor.lift??0)
    if (actor.shadowLayout && !hd)
      append({layout:actor.shadowLayout},actor.shadow)
    if (actor.effects) for (const part of actor.effects)
      append(part,actor.shadow,part.x-actor.x,part.y-actor.y)
    actor.seen=true
  }
  const entry = layout=>layout>=0xb6c2 && layout<=0xba7b && layout!==0xb84b
  const landing = items.some(item=>entry(item.layout)) && ball(ram)
  // The rescue carrier uses fixed layouts. Once released, the player
  // switches to a dynamic layout and the task reports screen coordinates.
  let returning
  for (let slot=0;slot<128;slot+=2) if (word(ram,0x4e1c+slot)===0xac) {
    returning=items.find(o=>o.layout<0x2000 && o.x===signed(ram,0x5f1c+slot) &&
                                             o.y===signed(ram,0x5f9c+slot))
    break
  }
  // Launch stars fan out from a single point even as the ball leaves.
  const stars=items.filter(o=>o.layout>=0xb012 && o.layout<0xb049)
  const center=(key,scroll)=>scroll+stars.reduce((sum,o)=>sum+o[key],0)/stars.length
  const burst=stars.length>=4 && [center('x',sx),center('y',sy)]
  const robot=field.id===184 && items.find(i=>i.layout===0xc4f0)
  const landingSpot=robot && items.find(i=>i.layout===0xc4c8)
  const feet=field.id===184 && items.find(i=>i.layout===0xc4b9)
  for (const item of items) {
    if (item.railFlash) continue
    if (opening?.twins && item.layout===opening.twins.layout &&
        (!opening.twins.falling || (Math.abs(item.x+sx-opening.x)<=4 &&
         Math.abs(item.y+sy-opening.y-opening.twins.dy)<=1))) continue
    // Low-priority OBJ masks hide Kirby below the lip of the cup on
    // the SNES. Terrain depth handles that in 3D. HD also replaces
    // the two flat layers with the actual opening and its inset bands.
    if (lipMask(item.layout)) continue
    if (cup && (isCup(item) || cupRim(item.layout) || cupMask(item.layout))) continue
    if (hd && (item.layout === 0xb84b || (item.layout>=0x9cf4 && item.layout<0x9dc6) ||
        item.layout===0xd2d0 || item.layout===0xd2dd || item.layout===0xd2ea)) continue
    const x = item.x + sx, y = item.y + sy
    if (field.id===184) {
      if (hd && (item.layout===0xc4b9 || item.layout===0xc4c8)) continue
      if (item.bucket===0 && [0xb393,0xb3a7,0xc653].includes(item.layout)) {
        append(item,null,memory.gutter??0)
        continue
      }
      if (item.layout===0x16ed && current) {
        append(item,current.anchor,x-current.x,y-current.y,-5)
        continue
      }
      if (item.layout>=0xc12b && item.layout<=0xc7f7) {
        // Keep the pilot, machine and their effects together through
        // the scripted jumps, even when individual tiles leave the map.
        const base=(item.layout<0xc4b9 ? feet :
          item.layout>=0xc4f0 && item.layout<=0xc649 ? landingSpot || robot : null) || item
        append(item,arenaPoint(field,base.x+sx,base.y+sy),item.x-base.x,item.y-base.y,-5)
        continue
      }
    }
    // The flight, release and bounce all play in screen axes around
    // the restored ball position. Don't sample terrain under each piece.
    if (item===returning || (item.layout>=0xbd17 && item.layout<0xbea2)) {
      const home=current??playerAnchor(ram,field,terrain,word(ram,0x1803)&2,hd)
      let dx=x-home.x
      // Bring the carrier in and out beyond the wider frame. Leave the
      // entire drop and the handoff at their original horizontal offsets.
      if (memory.gutter && item!==returning) {
        const t=Math.max(0,(Math.abs(dx)-32)/94)
        dx+=Math.sign(dx)*(memory.gutter+24)*t*t
      }
      append(item,home.anchor,dx,y-home.y,-5)
      continue
    }
    // On losing a life the ball stays put. The cartridge draws Kirby's
    // hop, fall and radial stars as screen offsets from that fixed point.
    // Project the origin once so orbiting cannot turn the fall sideways.
    if (current && ((item.layout>=0xbf5b && item.layout<=0xbfeb) ||
        (item.layout>=0xc0db && item.layout<=0xc117))) {
      append(item,current.anchor,x-current.x,y-current.y,-5)
      continue
    }
    // The vortex shares the cup's corner origin. The task increments
    // draw Y as it sinks, not as a move across the neighboring cells.
    if (forming && item.layout>=0xd446 && item.layout<=0xd51d) {
      const [u,v,h]=forming.shadow??forming.anchor
      const [cx,cy]=project(field,[u,v,h])
      // The falling flash straddles the floor for several frames before
      // the opening exists. Only mask the vortex once it descends into
      // the bore. The sparkle layer stays at the rim throughout.
      const sinking=opening && y>cy
      const face=item.layout>0xd4af ? 0 : sinking ? -4 : -1
      append(item,[u,v,h+(cy-y)/16],x-cx,0,face)
      continue
    }
    // The star, rider and trailing particles use screen offsets from
    // the tee on arrival and from the cup on departure. Their flight
    // continues after the gameplay position has stopped updating.
    if ((item.layout>=0xb5a8 && item.layout<=0xb6ba) ||
        (item.layout>=0xbbef && item.layout<=0xbd03) ||
        (field.starSky && item.layout>=0xbac4 && item.layout<0xbbef)) {
      const [u,v,h]=opening?.shadow??ball(ram)
      const [cx,cy]=project(field,[u,v,h])
      append(item,[u,v,h+(cy-y)/16],x-cx,0,-1)
      continue
    }
    if (item.layout>=0xe14d && item.layout<=0xe9da) {
      const actor=actors.find(a=>a.centered && a.x===x && a.y===y && a.layout===item.layout && !a.seen)
      if (actor) drawCentered(actor)
      continue
    }
    // The arrival flash, stars, dust and player are one animation
    // centered on the tee. Preserve their original relative offsets.
    if (landing && (entry(item.layout) ||
        players.some(p=>item.layout===p.base || item.layout===p.base+0xd0))) {
      const [tx,ty]=project(field,landing)
      append(item,landing,x-tx,y-ty,-1)
      continue
    }
    if (item.layout===0xbea2) {
      // A recovery tomato floats above the enemy that awarded it.
      // Its task retains the owner's slot throughout the rising animation.
      for (let slot=0;slot<128;slot+=2) {
        if (word(ram,0x4e1c+slot)!==0x5d || signed(ram,0x5f1c+slot)!==x ||
            signed(ram,0x5f9c+slot)!==y) continue
        const owner=actors.find(a=>a.slot===word(ram,0x531c+slot))
        if (!owner) continue
        const [u,v,z]=owner.anchor
        append(item,[u,v,z+(owner.y-y)/16],x-owner.x-32)
        break
      }
      continue
    }
    if (path.has(item)) {
      if (hd && item.layout!==0x8f75) continue
      // OB is a projected label. Its anchor can lie behind the cliff
      // edge even though the entire message needs to remain readable.
      append(item,path.get(item),0,0,item.layout===0x8f75 ? -5 : 0)
      continue
    }
    // Abilities have separate body, spark and trail pieces. Use the
    // player's world point for attached pieces and the recorded path for
    // emissions left behind in the air. Preserve each local art offset.
    const l=item.layout
    // The saucer and its pilot occupy separate layouts. Keep both in
    // front of the lip until the cartridge enables its sinking mask.
    if (cup && ufo && current && (isSaucer(l) ||
        (l>=pilotBase && l<=pilotBase+0x38)) &&
        Math.hypot(current.anchor[0]-cup[0],current.anchor[1]-cup[1])<.25) {
      append(item,current.anchor,x-current.x,y-current.y,masked ? -2 : -1)
      continue
    }
    // A waiting player's ability uses their own OBJ table, even while
    // the other player is moving. Do not attach it to the active trail.
    if (l>=0xa6ae && l<=0xab11) {
      const owner=players.find(p=>x===p.x && y===p.y)
      if (owner) { append(item,owner.anchor); continue }
    }
    if (current && ((l>=0x93f1 && l<=0x9409) || (l>=0x9dc6 && l<=0xb1f7))) {
      const attached=(l>=0xa144 && l<=0xa165) || (l>=0xa47e && l<=0xa506) ||
        isSaucer(l) || l===0xa686 || l===0xa69a || l>=0xb16b
      const [px,py]=burst && l>=0xb012 && l<0xb049 ? burst : [x,y]
      let best=current, error=Math.hypot(current.x-px,current.y-py)
      if (!attached && memory.trail) for (const sample of memory.trail) {
        const distance=Math.hypot(sample.x-px,sample.y-py)
        if (distance>=error) continue
        error=distance
        best=sample
      }
      const anchor=best.anchor??[best.u,best.v,best.z*65536/STEP]
      append(item,anchor,x-best.x,y-best.y,field.id===184 ? -5 : 0)
      continue
    }
    // Status portraits, meters, spin control and messages remain screen-space.
    // The power bar starts one bucket behind the spin panel while sliding
    // out, then joins it in bucket zero. Both use HUD coordinates throughout.
    // The day/night sequence also spans both buckets. Its contiguous
    // layout table starts with the sun's face, before the flames and moon.
    if ((item.bucket === 0 && (item.layout < 0x9533 || (item.layout>=0xc810 && item.layout<=0xc82e))) ||
        (item.layout >= 0x8f98 && item.layout < 0x906a) ||
        (item.bucket <= 1 && item.layout >= 0xd7f2 && item.layout <= 0xe120) ||
        (item.layout >= 0xb442 && item.layout < 0xb5a8)) {
      let shift=0
      // Keep the pan arrows at their native inset from the expanded edges.
      if (item.layout===0x8ef3) shift=-(memory.gutter??0)
      if (item.layout===0x8f11) shift=memory.gutter??0
      // The filled and empty tomato layouts (928b/9290) travel with
      // the shot meter, even when the row straddles a side cutoff.
      if (memory.gutter && item.layout>=0x9092 && item.layout<0x928b) {
        const portrait=item.layout===0x9092 || item.layout===0x90a6
        // BG3 has a cutout under each portrait. Probe the solid middle
        // of the status strip on the same row to detect the full panel.
        if (!portrait || !memory.hud[item.y*256+128])
          shift=item.x<64 ? -memory.gutter : item.x>192 ? memory.gutter : 0
      }
      append(item,null,shift)
      continue
    }
    if (item.layout===0xece6 || item.layout===0xecee || item.layout===0xecf6) {
      const owner = actors.find(a => a.x+32===x && a.shadowY===y)
      if (owner) {
        if (!owner.shadowSeen) enemyShadow(owner)
        continue
      }
    }
    // Two objects can coincide in screen space. Match the active
    // enemy layout as well as its task coordinates before guessing.
    const enemy = actors.find(a => a.layout===item.layout && a.x===x && a.y===y && !a.seen)
    if (enemy) {
      enemy.seen = true
      append(enemy.rotated ? {layout:enemy.rotated} : item,enemy.anchor,-32)
      continue
    }
    // The pre-shot flip lifts the player sprite, then switches to the
    // rolling layout on the way down. The physics anchor stays on the
    // ground. Convert the draw offset to height above that same point.
    const flip=players.find(p=>x===p.x && y<p.y &&
      (item.layout===p.base+0xd0 || item.layout===p.base+0xf1 ||
       item.layout===p.base || item.layout===p.base+0x30))
    if (flip) {
      const [u,v,h]=flip.anchor
      append(item,[u,v,h+(flip.y-y)/16])
      continue
    }
    const player = players.find(p => Math.abs(p.x-x)<=1 && Math.abs(p.y-y)<=1)
    if (player) {
      const [u,v,z]=player.anchor
      const sinking=cup && z<cup[2] && Math.hypot(u-cup[0],v-cup[1])<.25
      const level=hd && !poolFrozen(ram) ? poolSurface(ram,terrain,u,v) : null
      // Faces below -6 carry the water depth above the player's feet.
      const face=level!=null && level>z ? -6-(level-z) : 0
      append(item,player.anchor,x-player.x,y-player.y,sinking ? -2 : face)
      continue
    }
    const actor = actors.find(a => a.x === x && a.y === y)
    if (actor) {
      actor.seen = true
      append(item,actor.anchor,-32)
      continue
    }
    const centered = actors.find(a => a.x+32 === x && a.y === y)
    if (centered) {
      append(item,centered.anchor)
      continue
    }
    // The tee stays behind on the ground even when the player is airborne.
    if (item.layout === 0xb84b) {
      append(item,ground(field,terrain,x,y+1),0,-1)
      continue
    }
    const active = players.find(p => Math.abs(p.x-x)<=2 && Math.abs(p.y-y)<60)
    if (active && item.bucket === 0) append(item,active.anchor,x-active.x,y-active.y)
    else append(item,ground(field,terrain,x,y))
  }

  // The native queue can omit a live object's body, its shadow or both.
  // Rebuild missing pieces from the active tasks. Only the 3D camera
  // knows which ones are visible, even near a native viewport edge.
  for (const actor of actors) {
    const {slot, type, anchor} = actor
    if (actor.twins && !hd) {
      const {layout,dy,radius,launch,falling}=actor.twins
      const [u,v,z]=actor.shadow
      if (falling && dy>=21) continue
      for (const x of launch ? [-radius,radius] : [-6])
        append({layout},[u,v,z-dy/16],x-32,0,falling && dy>0 ? -2 : -1)
    }
    if (cup && isCup(actor)) continue
    if (actor.centered) {
      if (!actor.seen) drawCentered(actor)
      continue
    }
    if (actor.layout || actor.falling) {
      if (actor.layout && !actor.seen) append(actor.rotated ? {layout:actor.rotated} : actor,anchor,-32)
      if (actor.shadow && !actor.shadowSeen) enemyShadow(actor)
      continue
    }
    if (type === 0x48 && !actor.seen) {
      const phase = spritePointer(memory.rom,word(ram,0x5d9c+slot))
      if (phase >= 0xccf0 && phase < 0xcd2c) append({layout:phase},anchor,-32)
      append({layout:0xcd2c},anchor,-32)
    }
  }
  return new Float32Array(result.reverse().flat())
}

// Priority-zero tiles in the flat and sloped cup masks (D3C9 / D4B4 / D4D2)
// sit behind the playfield. The final PPU pixels in those spans belong
// to the floor or cliff. Copying them back would undo Accurate Lighting.
const cupMaskTiles=new Set([0x00ce,0x00cc,0x04ae,0x4aac,0x0aac,0x40ce,0x40cc,0x00ae,0x40ae])

// Compare BG3 with the clean background in WRAM one tile at a time.
// Two-player star counters share rows, but the space between them
// belongs to the 3D scene and must never copy the native camera view.
// At home, keep hardware OBJ priorities and scanline limits exactly.
export function overlayMask(mask, {ram,vram,oam,registers}, field, home) {
  mask.fill(0)
  for (let row = 0; row < 32; ++row) {
    for (let col = 0; col < 32; ++col) {
      const address = 2*(row*32+col)
      if (word(vram,0x7800+address) === word(ram,0xdadc+address)) continue
      const x = col*8-field.skyX
      for (let i = 0; i < 8; i++) {
        const y = (row*8+i-field.skyY)&255
        if (y >= 224) continue
        for (let j = 0; j < 8; j++) mask[256*y+((x+j)&255)] = 1
      }
    }
  }
  // Mark detached score columns once for both HUD renderers. The top of
  // a pause panel can share these rows, but continues past the 16px strip.
  if (ram[0x17ff] && !home) for (let y=0;y<144;y++) {
    const row=y*256
    if (mask[row+8] && mask[row+23] && !mask[row+24]) mask.fill(2,row+8,row+24)
    if (mask[row+247] && mask[row+232] && !mask[row+231]) mask.fill(2,row+232,row+248)
  }
  if (!home) return
  for (let i = 0; i < 128; ++i) {
    const hi = (oam[512+(i>>2)] >> ((i&3)*2)) & 3
    const x = oam[i*4] - ((hi&1) << 8)
    let y = oam[i*4+1]
    if (y >= 240) y -= 256
    const side = (hi&2) ? 16 : 8
    if (x <= -side || x >= 256) continue
    // Transparent OBJ pixels must leave the lit surface visible. Copying a
    // whole bounding box would put patches of baked shading around sprites.
    const attr = word(oam,i*4+2)
    if (cupMaskTiles.has(attr)) continue
    for (let j = Math.max(0,-y); j < Math.min(224-y,side); ++j) {
      const v = attr & 0x8000 ? side-1-j : j
      for (let k=0; k<side; k+=8) {
        const u = attr & 0x4000 ? side-8-k : k
        const tile = (attr&256) | (((attr&240)+16*(v>>3))&240) | ((attr+(u>>3))&15)
        const at = ((registers[1]&7)*16384 + tile*32 + 2*(v&7)) & 65535
        const opaque = vram[at] | vram[at+1] | vram[at+16] | vram[at+17]
        for (let b=0; b<8; ++b) {
          const col = x+k+b
          if (col>=0 && col<256 && (opaque & (1 << (attr&0x4000 ? b : 7-b))))
            mask[256*(y+j)+col] = 1
        }
      }
    }
  }
}
