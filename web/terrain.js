// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { word, signed, fixed } from './console.js'

// The game's vertical unit is 0x5a82 in 16.16 physics coordinates.
// Convert to elevation steps only for drawing. U,V are cell coordinates.
export const STEP = 0x5a82
// Eye distance and focal length in native pixels at 1x. Increasing
// both together reduces foreshortening while preserving pivot scale.
export const FOCAL_LENGTH = 640
export function ball(ram, player = word(ram, 0x1803) & 2) {
  return [
    fixed(ram, 0xd8aa + player, 0xd8ae + player),
    fixed(ram, 0xd8b2 + player, 0xd8b6 + player),
    fixed(ram, 0xd8ba + player, 0xd8be + player) * 65536 / STEP,
  ]
}

export function project(field, [u, v, h]) {
  return [field.ox + 32 * (u + v), field.oy + 16 * (u - v - h)]
}

// The warp task sets its destination before either the player draw
// position or the physics coordinates switch over to the new panel.
export function warpExit(ram,terrain) {
  if (!word(ram,0x6a48)) return
  const u=fixed(ram,0xd9f0,0xd9f2), v=fixed(ram,0xd9f4,0xd9f6)
  const z=terrain.sample(u,v)
  if (z!=null) return [u,v,z]
}

// The ROM contains a slope selector per triangular quarter of a cell.
// Tables are LoROM file offsets. Use continuous planes between samples,
// leaving the game's quantized collision routines completely independent.
function makeShapes(rom) {
  return Array.from({ length: 28 }, (_, shape) => {
    const planes = []
    for (let i = 0; i < 4; ++i) {
      const index = shape * 8 + i * 2
      const ramp = word(rom, 0x9d81 + index)
      const flat = signed(rom, 0x9569 + index)
      const cut = word(rom, 0x9629 + 2 * shape) / STEP
      // Coefficients of a*u + b*v + c.
      planes.push(shape >= 16 && flat >= 0 ? [0, 0, flat / STEP] : [
        [0,0,1], [0,1,0], [-1,0,1], [0,-1,1], [1,0,0],
        [-1,1,1-cut], [-1,-1,2-cut], [1,-1,1-cut], [1,1,-cut],
      ][ramp])
    }
    return (u, v) => {
      const quarter = u + v < 1 ? (u >= v ? 0 : 3) : (u >= v ? 1 : 2)
      const [a, b, c] = planes[quarter]
      return a * u + b * v + c
    }
  })
}

const corners = [[0,0], [1,0], [1,1], [0,1]]
const adjacent = [[0,-1], [1,0], [0,1], [-1,0]]

// Radii in native pixels before foreshortening. Each spoke starts on
// the square cell boundary and follows the actual surface to the bore.
// Adjacent bands share vertices, so the rim needs no depth offset.
function cupCell(out,cell,[x,y,z]) {
  const bottom=Math.max(.01,z-1)
  const bands=[20,14.5,13.5,13,10,9.25]
  function spoke(i) {
    const angle=(i%96)*Math.PI/48-3*Math.PI/4
    const u=Math.cos(angle), v=Math.sin(angle)
    const point=r=>{
      const a=u*r, b=v*r
      return [x+a,y+b,cell.at(.5+a,.5+b)]
    }
    return [point(.5/Math.max(Math.abs(u),Math.abs(v))),
      ...bands.map(r=>point(r/(32*Math.SQRT2)))]
  }
  let a=spoke(0)
  for (let i=0;i<96;i++) {
    const b=spoke(i+1)
    // Six spans per sector. The console cycles four palette entries
    // around the white band. Keep those same indices at every angle.
    const stripe=251+((1+Math.floor(i/6))&3)
    const inks=[0,-stripe,-242,-244,-250,-243]
    for (let j=0;j<inks.length;j++) {
      const k=inks[j]
      out.push(...a[j],k,...b[j],k,...b[j+1],k, ...a[j],k,...b[j+1],k,...a[j+1],k)
    }
    const p=a.at(-1), q=b.at(-1)
    const lowP=[p[0],p[1],bottom], lowQ=[q[0],q[1],bottom]
    out.push(...p,-240,...q,-240,...lowQ,-240, ...p,-240,...lowQ,-240,...lowP,-240,
      ...lowP,-241,...lowQ,-241,x,y,bottom,-241)
    a=b
  }
}

export class Terrain {
  constructor({ ram, rom, courseShapes }, field) {
    const { width, height } = field
    this.width = width
    this.height = height
    this.id = field.id
    this.shapes = makeShapes(rom)
    this.cells = []
    this.maxHeight = 0
    const saved=ram[0x6b90]===0x44 && courseShapes?.id===field.id ? courseShapes.data : null
    for (let i = 0; i < width * height; ++i) {
      const shape = saved ? saved[i] : ram[0x6b90 + i], level = ram[0x7390 + i]
      if (!shape || shape > 27 || level >= 100) continue
      const base = (word(rom, 0x40000 + 2*level) + 65536 * word(rom, 0x400c8 + 2*level)) / STEP
      const at = (du, dv) => base + this.shapes[shape](du, dv)
      this.cells[i] = { at, heights: corners.map(([u, v]) => at(u, v)) }
      this.maxHeight = Math.max(this.maxHeight,Math.ceil(base)+1)
    }
    this.vertices = this.buildMesh()
  }

  cell(u, v) {
    if (u < 0 || u >= this.width || v < 0 || v >= this.height) return
    return this.cells[Math.floor(v) * this.width + Math.floor(u)]
  }

  sample(u, v) {
    return this.cell(u, v)?.at(u % 1, v % 1)
  }

  buildMesh(openings,cup) {
    const out = []
    for (let y = 0; y < this.height; y++) for (let x = 0; x < this.width; x++) {
      const cell = this.cell(x, y)
      if (!cell) continue
      // Close each occupied cell at the foot of the cliffs. A negative
      // material ID marks the underside, including around gaps in the map.
      const base = corners.map(([u,v]) => [x+u,y+v,0,-1])
      out.push(...base[0],...base[2],...base[1], ...base[0],...base[3],...base[2])
      const center = [x + 0.5, y + 0.5, cell.at(0.5, 0.5), 0]
      const ring = corners.map(([u, v], i) => [x + u, y + v, cell.heights[i], 0])
      // Only the HD mesh has cutouts. Trace each opening in the same
      // order as the outer ring so the remaining floor meets its lip.
      const opening = openings?.get(y*this.width+x)
      const inner = opening?.map(([u,v,offset=0])=>[x+u,y+v,cell.at(u,v)+offset,0])
      const hole = cup && x===Math.floor(cup[0]) && y===Math.floor(cup[1])
      if (hole) cupCell(out,cell,center)
      // Extend inset pit corners with true floor triangles so both
      // lighting modes and the checker use the same slope as the rim.
      if (!hole && opening?.miters) for(const miter of opening.miters) {
        const [a,b,c,d]=miter.map(([u,v,dz])=>[x+u,y+v,cell.at(u,v)+dz,0])
        out.push(...a,...b,...c, ...a,...c,...d)
      }
      for (let edge = 0; edge < 4; ++edge) {
        const a = ring[edge], b = ring[(edge + 1) % 4]
        if (!hole && inner) {
          const c = inner[(edge+1)%4], d = inner[edge]
          if (a[1-edge%2]!==d[1-edge%2]) {
            out.push(...a,...b,...c, ...c,...d,...a)
          }
        } else if (!hole) out.push(...a, ...b, ...center)
        const [dx, dy] = adjacent[edge]
        const neighbor = this.cell(x + dx, y + dy)
        const h0 = neighbor?.heights[(edge + 3) % 4] ?? 0
        const h1 = neighbor?.heights[(edge + 2) % 4] ?? 0
        // Only emit the exposed part. Opposing slopes can cross halfway.
        const d0 = a[2] - h0, d1 = b[2] - h1
        if (d0 <= 0 && d1 <= 0) continue
        // Pack the exposed elevation range around the internal ledge flag.
        // A ramp can expose part of a block at either end of the face.
        const wall = Math.round(Math.max(a[2],b[2])) | (neighbor ? 256 : 0)
          | (Math.round(Math.min(h0,h1)) << 9)
        const topA = [a[0], a[1], a[2], wall], topB = [b[0], b[1], b[2], wall]
        const baseA = [a[0], a[1], h0, wall], baseB = [b[0], b[1], h1, wall]
        if (d0 * d1 < 0) {
          const t = d0 / (d0 - d1)
          const mid = topA.map((c, i) => c + (topB[i] - c) * t)
          if (d0 > 0) out.push(...topA, ...baseA, ...mid)
          else out.push(...mid, ...baseB, ...topB)
        } else {
          if (d0 > 0) out.push(...topA, ...baseA, ...topB)
          if (d1 > 0) out.push(...topB, ...baseA, ...baseB)
        }
      }
    }
    return new Float32Array(out)
  }
}

const stepSize=32/Math.sqrt(3)
// The boss scrolls independently of Kirby. Its scripted sprites can
// extend beyond the arena, so continue its flat plane past the edges.
export function arenaPoint(field,x,y) {
  const sum=(x-field.ox)/32, diff=(y-field.oy)/16+3
  return [(sum+diff)/2,(sum-diff)/2,3]
}

export class Camera {
  perspective = false

  constructor() { this.reset() }

  reset() {
    this.yaw = 0
    this.pitch = 30
    this.zoom = 1
    this.panX = this.panY = 0
  }

  get home() {
    return !this.yaw && this.pitch === 30 && this.zoom === 1 && !this.panX && !this.panY
  }

  move(yaw, pitch, scale = 1) {
    this.yaw = ((this.yaw + yaw + 540) % 360) - 180
    this.pitch = Math.min(84, Math.max(-84, this.pitch + pitch))
    this.zoom = Math.min(3, Math.max(0.32, this.zoom * scale))
  }

  // Project the whole rim and the space used by the rising vortex.
  // Use the same tilt, depth and perspective divisor as the vertex shader.
  seesCup(end,target,screen,[c,s,ct,st],width,terrain) {
    const x=32*(end[0]-target[0]+end[1]-target[1])
    const y=32*(end[0]-target[0]-end[1]+target[1])
    const forward=y*c+x*s, z=(end[2]-target[2])*stepSize
    const distance=FOCAL_LENGTH/Math.min(this.zoom,1)
    const w=this.perspective ? 1-(forward*ct+z*st)/distance : 1
    if (w<=0) return false
    const scale=this.zoom/w
    const px=screen[0]-128+(x*c-y*s)*this.zoom
    const py=112+(screen[1]-112+(forward*st-z*ct)*this.zoom)/w
    if (Math.abs(px/w)+22*scale>width/2 || py<32*scale || py+22*scale>224) return false

    // Trace toward the eye as well. A high ledge can hide a cup whose
    // projection is comfortably inside the frame.
    // The look-ahead offsets the optical axis from the orbit center.
    const right=this.perspective ? (128-screen[0])/this.zoom : 0
    const down=this.perspective ? (112-screen[1])/this.zoom : 0
    const reach=distance*ct+down*st
    const du=((c+s)*reach+(c-s)*right)/64
    const dv=((s-c)*reach+(c+s)*right)/64
    const eye=this.perspective ? target : end
    const ray=[eye[0]+du-end[0],eye[1]+dv-end[1],
      eye[2]+(distance*st-down*ct)/stepSize-end[2]]
    for(let i=2;i<distance;i+=2) {
      const t=i/distance
      const h=terrain.sample(end[0]+ray[0]*t,end[1]+ray[1]*t)
      if (h!=null && h>end[2]+ray[2]*t+.02) return false
    }
    return true
  }

  transform(ram, field, terrain, hd=false, width=256) {
    let target = ball(ram)
    // During hit pauses the sprite has reached the contact point, but
    // the player slot holds the previous tick until play resumes. Use
    // the motion task's position only when the drawn coordinates confirm it.
    if (!word(ram,0x6a48) && !field.turn) {
      const player=word(ram,0x1803)&2
      const x=signed(ram,0x91e+player), y=signed(ram,0x93e+player)
      const [px,py]=project(field,target)
      if (Math.abs(px-x)>1 || Math.abs(py-y)>1) {
        const contact=[fixed(ram,0xd9f0,0xd9f2),fixed(ram,0xd9f4,0xd9f6),
          fixed(ram,0xd9f8,0xd9fa)*65536/STEP]
        const [cx,cy]=project(field,contact)
        if (Math.abs(cx-x)<=1 && Math.abs(cy-y)<=1 && terrain.cell(...contact))
          target=contact
      }
    }
    if (!terrain.cell(...target)) {
      // Out-of-bounds or in flight above a gap.
      if (!Number.isFinite(target[0]) || Math.abs(target[0]) > field.width + 8 ||
          Math.abs(target[1]) > field.height + 8) target = [field.width/2, field.height/2, 1]
    }
    const angle = this.yaw * Math.PI / 180, tilt = this.pitch * Math.PI / 180
    // Only the native home view has to line up with the PPU raster.
    // Pan, orbit and zoom stay immediate at every resolution.
    const smooth = hd || width>256 || !this.home || this.perspective
    let sx = smooth ? field.cameraX ?? field.sx : field.sx
    let sy = smooth ? field.cameraY ?? field.sy : field.sy
    if (smooth && field.turn) {
      const {from,progress:p}=field.turn
      const start=ball(ram,from), t=p*p*(3-2*p)
      target=target.map((v,i)=>start[i]+(v-start[i])*t)
    }
    const exit = field.warpStart && warpExit(ram,terrain)
    if (smooth && exit) {
      // Follow the progress of the native pan in all three axes. A
      // screen-space offset alone only works at the original angle.
      const [startX,startY]=field.warpStart, [endX,endY]=project(field,exit)
      const vx=endX-128-startX, vy=endY-111-startY
      const length2=vx*vx+vy*vy
      const t=length2 ? ((sx-startX)*vx+(sy-startY)*vy)/length2 : 1
      target=target.map((p,i)=>p+(exit[i]-p)*Math.max(0,Math.min(1,t)))
    }
    // Keep the pivot on the lip while the ball sinks. The hole can be
    // well below screen center after an aerial shot or near a map edge.
    const cup = word(ram,0x6a0a)
    if (cup<64 && Math.hypot(target[0]-word(ram,0xb538+cup)-.5,
                             target[1]-word(ram,0xb578+cup)-.5)<.25) {
      const floor = terrain.sample(target[0],target[1])
      if (floor!=null && target[2]<floor) {
        target[2]=floor
        // The star and its trail use the displayed scroll. Match their
        // tick even when the ascent outruns the camera smoothing window.
        if (field.departureY!=null && field.sy<field.departureY) {
          sy=field.sy
          target[2]+=(field.departureY-sy)/16
        }
      }
    }
    // Remove the cartridge tour from the ordinary look-ahead. The
    // renderer can then choose independently whether to show the cup.
    const tour=smooth && cup<64 && field.cupTour
    if (tour && field.revealStart) {
      sx-=field.revealScroll[0]-field.revealStart[0]
      sy-=field.revealScroll[1]-field.revealStart[1]
    }
    const [x, y] = project(field, target)
    const rotation = [Math.cos(angle), Math.sin(angle), Math.cos(tilt), Math.sin(tilt)]
    if (field.id===184) {
      // Leave space below the tee during the machine's entrance and
      // the last hit, when Kirby sits at the bottom of the native frame.
      const pivot=this.perspective ? 208 : 112
      return {target:arenaPoint(field,sx+128,sy+pivot),zoom:this.zoom*(this.perspective ? .9 : 1),
        screen:[128+this.panX,112+(this.perspective ? 82 : 0)*this.zoom+this.panY],rotation}
    }
    const [startX,startY] = (this.perspective && field.panStart) || [sx,sy]
    if (this.perspective && (field.panStart || this.panX || this.panY)) {
      // Keep the original look-ahead and translate the camera parallel
      // to the course. The cartridge's 30° projection halves distances
      // along the ground in the vertical screen direction.
      const right = sx - startX - this.panX / this.zoom
      const forward = 2 * (sy - startY - this.panY / this.zoom)
      // Invert the camera yaw and the U,V diagonals from the vertex shader.
      const [cos,sin] = rotation
      const sum = (right*cos + forward*sin) / 32
      const diff = (forward*cos - right*sin) / 32
      target = [target[0]+(sum+diff)/2, target[1]+(sum-diff)/2, target[2]]
    }
    // Preserve the SNES look-ahead at home. Ease toward the ball as
    // the view turns so a reverse angle never puts it behind the camera.
    // Screen offsets bypass the shader's world zoom. Scale look-ahead
    // down with the course so it cannot pull the view backward at low zoom.
    const follow = Math.min(1,this.zoom) * (!this.perspective && word(ram, 0x6aae) ? 1 :
      Math.max(0, rotation[0]) ** 2 / Math.max(1, this.zoom))
    const screen = [128 + (x-startX-128)*follow, 112 + (y-startY-112)*follow]
    if (!this.perspective) {
      screen[0] += this.panX
      screen[1] += this.panY
    }
    if (tour) {
      const u=word(ram,0xb538+cup)+.5, v=word(ram,0xb578+cup)+.5
      const end=[u,v,terrain.sample(u,v)]
      if (end[2]==null) return {target,screen,rotation}
      if (this.tour!==tour) {
        this.tour=tour
        this.showCup=!this.seesCup(end,target,screen,rotation,width,terrain)
      }
      if (this.showCup) {
        let t=0
        if (field.revealStart) {
          const [px,py]=project(field,end)
          const [ax,ay]=field.revealStart, [rx,ry]=field.revealScroll
          const vx=px-128-ax, vy=py-109-ay
          t=Math.max(0,Math.min(1,((rx-ax)*vx+(ry-ay)*vy)/Math.max(1,vx*vx+vy*vy)))
        } else if (!tour.panned) {
          const p=Math.max(0,Math.min(1,tour.age/20,1-tour.release/20))
          t=p*p*(3-2*p)
        }
        target=target.map((value,i)=>value+(end[i]-value)*t)
        screen[0]+=(128-screen[0])*t
        screen[1]+=(112-3*follow-screen[1])*t
      }
    }
    return {target, screen, rotation}
  }
}
