import { signed, word, fixed, spriteBuckets, starLayout } from './console.js'
import { ball, project, STEP, warpExit } from './terrain.js'
import { recessAt } from './obstacles.js'

// Mirror the native draw queue, including dynamic layouts the game writes
// to WRAM. A layout is a group of OBJ tiles anchored at one draw position.
function expand({rom, ram}, layout) {
  const pieces = []
  for (let i = 0; layout && i < 64; ++i) {
    const data = layout < 0x2000 ? ram : rom
    const at = layout < 0x2000 ? layout : 0x40000 + layout
    if (data[at] === 0x80) { layout = word(data, at + 1); continue }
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

export function spriteView(memory,yaw,ram=memory.spriteRam ?? memory.ram) {
  const {rom,registers} = memory
  const items = queued(ram)
  let vram = memory.vram
  // While surveying a shot the native queue drops the standing player
  // and shadow beyond its viewport. The pose tiles still animate there.
  const activePlayer=word(ram,0x1803)&2
  const base=activePlayer ? 0x9933 : 0x9533
  const x=signed(ram,0x91e+activePlayer)-signed(ram,0x86)
  const y=signed(ram,0x93e+activePlayer)-signed(ram,0x88)
  const aim=word(ram,0xd9b4)
  if ((x<0 || x>=256 || y<0 || y>=224) && aim<360 && signed(ram,0x87e+activePlayer)>=0 &&
      !items.some(o=>o.layout>=base && o.layout<base+0x3c0)) {
    const at=((registers[1]&7)*0x4000+(activePlayer ? 0x1e0 : 0x1c0)*32)&0xffff
    if (standingFrame(rom,vram,at)>=0) {
      const pose=poses.findLast(p=>p.start<=(360-aim)%360)
      items.push({bucket:1,layout:base+(pose.flip ? 0x30 : 0),x,y})
      const shadow=activePlayer ? 0x9d5d : 0x9cf4
      if (!items.some(o=>o.layout>=shadow && o.layout<shadow+0x69))
        items.push({bucket:6,layout:shadow,x,y})
    }
  }
  if (yaw) for (const item of items) {
    const player = item.layout >= 0x9900 ? 2 : 0
    const layout = player ? 0x9933 : 0x9533
    if (item.layout !== layout && item.layout !== layout+0x30) continue
    const at = ((registers[1]&7)*0x4000 + (player ? 0x1e0 : 0x1c0)*32) & 0xffff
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
    if (vram === memory.vram) vram = vram.slice()
    vram.set(rom.subarray(start,start+frameBytes),at)
  }
  return {ram,rom,vram,items,trail:memory.trail,stars:memory.stars}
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
        const layout=word(ram,addr+slot)
        if (layout>=0xe92e && layout<=0xe9bb) parts.push({x,y,layout})
      }
    } else {
      const phase=word(ram,0x5d9c+slot)
      if (phase<2) parts.push({x,y,layout:word(rom,0x4ccdd+2*phase)})
    }
  }
  return parts
}

// Registry objects are referenced to the far corner. Their art convention
// offsets the visual center by half a cell on each axis.
export function courseObjects({ram,rom,stars}, field, terrain) {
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
        actor.layout=word(rom,0x4cc27+2*phase)
      else actor.shadow=actor.anchor
    }
    // Gordos and storm clouds use centered coordinates. Read their
    // tasks even when the original viewport omits both sprite layers.
    const gordo = actor.type===0x4c || actor.type===0x4d
    const cloud = actor.type>=0x51 && actor.type<=0x53
    if (gordo || cloud) {
      const table=word(ram,0x5e1c+slot), phase=word(ram,0x5d9c+slot)
      if (table<0xcc47 || table>0xccd3 || phase>=12) continue
      actor.layout=word(rom,0x40000+table+2*phase)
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
        if (actor.shadowLayout) actor.radius=16
        // The center of the body sits 32 native pixels above the
        // strike point. Leave the two-pixel bob in its animation.
        actor.lift=32
        actor.anchor[2]=floor+actor.lift/16
        actor.effects=cloudEffects({ram,rom},actor)
      }
    }
    if (actor.type === 0x49) {
      const phase = word(ram,0x5d9c+slot), table = word(ram,0x5e1c+slot)
      if (table >= 0x8000 && phase < 512) {
        // The registry gives the reference level. The task's draw Y
        // includes both the ramp correction and the current takeoff
        // animation. One vertical step spans 16 native screen pixels.
        const drawY = signed(ram,0x5f9c+slot)
        const floor = terrain.sample(u+.5,v+.5) ?? z
        actor.layout = word(rom,0x40000+table+phase*2)
        if (starLayout(actor.layout)) {
          actor.spin=(stars?.get(slot)?.angle ?? phase*24)*Math.PI/192
        }
        actor.shadow = [u+.5,v+.5,floor]
        actor.shadowY = actor.y + 16*(z-floor)
        actor.anchor[2] += (actor.y-drawY)/16
        actor.y = drawY
      }
    }
    list.push(actor)
  }
  return list
}

// The last enemy becomes the opening, even when the PPU has culled its
// sprites. The four dither patterns in the center tile reveal the rim
// independently of the spinning effect above it.
const isCup = actor=>actor.layout===0xd36f || actor.layout===0xd58b
export function cupState(actors,vram) {
  const center=actors.find(isCup)?.shadow
  if (!center) return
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
    shadowZ-=drop
  }
  return {anchor,shadowZ,x,y,base:i ? 0x9933 : 0x9533}
}

// The first 32 rows index enemies and ranges of trajectory dots by cell.
// The last row holds the dots themselves, up to a full draw queue bucket.
export class GroundShadows {
  cells = new Float32Array(64*33*4)
  players = new Float32Array(6)

  update(view,field,terrain,actors=courseObjects(view,field,terrain),hd=true) {
    this.cells.fill(0)
    this.players.fill(-1)
    for (const actor of actors) {
      if (!actor.shadow || actor.centered) continue
      const tree = actor.type===0x48
      const star = actor.spin!=null
      // Enemy frames are assembled in WRAM. Other ROM layouts in the
      // same task slot include the cup that replaces the last enemy.
      if (!tree && (!hd || !actor.layout || (!star && actor.layout>=0x2000))) continue
      const [u,v,z] = actor.shadow
      const i = 4*(Math.floor(u)+field.width*Math.floor(v))
      this.cells[i] = z
      this.cells[i+1] = tree ? 12 : star ? 6 : 8
    }
    if (!hd) return
    let count=0
    const disc=([u,v,z],radius)=>{
      if (z==null || count>=64) return
      const reach=radius/(32*Math.SQRT2)
      this.cells.set([u,v,z,radius],4*(2048+count))
      // A disc can straddle a cell edge or a four-way corner.
      for(let y=Math.floor(v-reach);y<=v+reach;y++) for(let x=Math.floor(u-reach);x<=u+reach;x++) {
        if (!terrain.cell(x,y)) continue
        const i=4*(x+field.width*y)
        if (!this.cells[i+3]) this.cells[i+2]=count
        this.cells[i+3]=count+1
      }
      count++
    }
    for (const actor of actors) if (actor.radius) disc(actor.shadow,actor.radius)
    for (const [item,anchor] of guide(view,field,terrain,true)) {
      // Project the animated dot itself. The native shadow can be culled
      // independently or belong to the far side of a cliff edge.
      if (item.layout>=0x8f75) continue
      const [u,v]=anchor
      disc([u,v,terrain.sample(u,v)],item.layout>=0x8f57 ? 2 : 2.75)
    }
    for (const i of [0,2]) {
      if (signed(view.ram,0x87e+i)<0) continue
      const {anchor:[u,v],base,shadowZ}=playerAnchor(view.ram,field,terrain,i,hd)
      if (shadowZ==null) continue
      const kind=view.ram[0x8390+Math.floor(v)*field.width+Math.floor(u)]
      // The cartridge suppresses shadows on warp panels. Follow the
      // player artwork there, excluding the teleport stars and flashes.
      const onWarp=kind>=0xb0 && kind<=0xb8
      const first=i ? 0x9d5d : 0x9cf4, end=i ? 0x9dc6 : 0x9d5d
      const visible=view.items.some(({layout})=>onWarp
        ? layout>=base && layout<(i ? 0x9cf4 : 0x9933)
        : layout>=first && layout<end && expand(view,layout).some(p=>shadowPiece(p.tile,p.size)))
      if (visible) this.players.set([u,v,shadowZ],i ? 3 : 0)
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
  return result
}

export function billboards(memory, field, terrain, hd=false, actors=courseObjects(memory,field,terrain)) {
  const {ram} = memory
  const sx = signed(ram,0x86), sy = signed(ram,0x88)
  const items = memory.items ?? queued(ram)
  const opening = actors.find(isCup)
  const forming = opening ?? actors.find(a=>a.slot===word(ram,0x6a0a) && a.type===0x49)
  const cup = hd && opening?.shadow
  const players = [0,2].filter(i => signed(ram,0x87e+i)>=0)
    .map(i=>playerAnchor(ram,field,terrain,i,hd))
  const current=players.find(p=>p.base===(word(ram,0x1803)&2 ? 0x9933 : 0x9533))
  const result = []
  const path=guide(memory.items ? memory : {ram,items},field,terrain,hd)
  function append(item, anchor, dx = 0, dy = 0, face = 0) {
    if (hd && starLayout(item.layout)) return
    // Both the animated face and the trunk share the tree's root pivot.
    if (item.layout>=0xccf0 && item.layout<=0xcd2c) face=-3
    // Tee, cup, grounded shadows. Their offsets describe a horizontal
    // footprint in the original 2:1 projection, not billboard height.
    const flat = item.layout === 0xb84b || item.layout === 0xecf6 ||
      (item.layout>=0xe241 && item.layout<=0xe260) || item.layout===0xe921 ||
      isCup(item) || item.layout === 0xd374 || item.layout===0xd59a ||
      (item.layout >= 0x9cf4 && item.layout <= 0x9da0)
    for (const part of expand(memory,item.layout)) {
      if (hd && shadowPiece(part.tile,part.size)) continue
      result.push([...(anchor ?? [item.x,item.y,0]), !anchor ? 1 : flat ? 2 : face,
        part.x+dx,part.y+dy,part.tile,part.size])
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
      result.push([...actor.shadow,face,part.x,part.y,part.tile,part.size])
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
  // Launch stars fan out from a single point even as the ball leaves.
  const stars=items.filter(o=>o.layout>=0xb012 && o.layout<0xb049)
  const center=(key,scroll)=>scroll+stars.reduce((sum,o)=>sum+o[key],0)/stars.length
  const burst=stars.length>=4 && [center('x',sx),center('y',sy)]
  for (const item of items) {
    if (item.railFlash) continue
    // Low-priority OBJ masks hide Kirby below the lip of the cup on
    // the SNES. Terrain depth handles that in 3D. HD also replaces
    // the two flat layers with the actual opening and its inset bands.
    if (item.layout === 0xd3c9 || item.layout===0xd4d2) continue
    if (cup && (isCup(item) || item.layout===0xd374 || item.layout===0xd39c ||
        item.layout===0xd59a || item.layout===0xd5b3)) continue
    if (hd && (item.layout === 0xb84b || (item.layout>=0x9cf4 && item.layout<0x9dc6) ||
        item.layout===0xd2d0 || item.layout===0xd2dd || item.layout===0xd2ea)) continue
    const x = item.x + sx, y = item.y + sy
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
        (item.layout>=0xbbef && item.layout<=0xbd03)) {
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
    if (current && ((l>=0x93f1 && l<=0x9409) || (l>=0x9dc6 && l<=0xb1f7))) {
      const attached=(l>=0xa144 && l<=0xa165) || (l>=0xa47e && l<=0xa506) ||
        l===0xa53c || l===0xa55d || l===0xa686 || l===0xa69a || l>=0xb16b
      const [px,py]=burst && l>=0xb012 && l<0xb049 ? burst : [x,y]
      let best=current, error=Math.hypot(current.x-px,current.y-py)
      if (!attached && memory.trail) for (const sample of memory.trail) {
        const distance=Math.hypot(sample.x-px,sample.y-py)
        if (distance>=error) continue
        error=distance
        best=sample
      }
      const anchor=best.anchor??[best.u,best.v,best.z*65536/STEP]
      append(item,anchor,x-best.x,y-best.y)
      continue
    }
    // Status portraits, meters, spin control and messages remain screen-space.
    // The power bar starts one bucket behind the spin panel while sliding
    // out, then joins it in bucket zero. Both use HUD coordinates throughout.
    if ((item.bucket === 0 && (item.layout < 0x9533 || (item.layout>=0xc810 && item.layout<=0xc82e))) ||
        (item.layout >= 0x8f98 && item.layout < 0x906a) ||
        (item.bucket <= 1 && item.layout >= 0xdb00 && item.layout <= 0xe120) ||
        (item.layout >= 0xb442 && item.layout < 0xb5a8)) {
      append(item,null)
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
      append(item,enemy.anchor,-32)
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
      append(item,player.anchor,x-player.x,y-player.y,sinking ? -2 : 0)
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
    if (cup && isCup(actor)) continue
    if (actor.centered) {
      if (!actor.seen) drawCentered(actor)
      continue
    }
    if (actor.layout) {
      if (!actor.seen) append(actor,anchor,-32)
      if (actor.shadow && !actor.shadowSeen) enemyShadow(actor)
      continue
    }
    if (type === 0x48 && !actor.seen) {
      const phase = word(ram,0x5d9c+slot)
      if (phase >= 0xccf0 && phase < 0xcd2c) append({layout:phase},anchor,-32)
      append({layout:0xcd2c},anchor,-32)
    }
  }
  return new Float32Array(result.reverse().flat())
}

// Priority-zero tiles in the flat and sloped cup masks (D3C9 / D4D2)
// sit behind the playfield. The final PPU pixels in those spans belong
// to the floor or cliff. Copying them back would undo Accurate Lighting.
const cupMaskTiles=new Set([0x04ae,0x4aac,0x0aac,0x40ce,0x40cc,0x00ae,0x40ae])

// BG3 is composed on top of a clean copy in WRAM. Capture the actual HUD
// spans (including transparent interiors), regardless of player count.
// At home, keep hardware OBJ priorities and scanline limits exactly.
export function overlayMask(mask, {ram,vram,oam,registers}, field, home) {
  mask.fill(0)
  for (let row = 0; row < 32; ++row) {
    let left = 32, right = -1
    for (let col = 0; col < 32; ++col) {
      const address = 2*(row*32+col)
      if (word(vram,0x7800+address) !== word(ram,0xdadc+address)) {
        left = Math.min(left,col)
        right = col
      }
    }
    if (left > right) continue
    for (let i = 0; i < 8; i++) {
      const y = (row*8+i-field.skyY)&255
      if (y >= 224) continue
      for (let x = left*8; x < (right+1)*8; ++x) mask[256*y+((x-field.skyX)&255)] = 1
    }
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
