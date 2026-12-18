import { project } from './terrain.js'
import { signed } from './console.js'

// The low four edge bits run around the cell in corner order. The
// six interior barriers (0x28..0x2d) connect pairs of edge midpoints.
const midpoints = [[.5,0],[1,.5],[.5,1],[0,.5]]
const interior = [[0,2],[3,1],[3,0],[3,2],[2,1],[0,1]]

// Work in the camera's unprojected pixel units so the cross section
// stays circular on ramps, at bends and when viewed nearly edge-on.
const cellSize = 32*Math.SQRT2
const stepSize = cellSize/Math.sqrt(6)
const lift = 1.45, shadowRadius = 1.15
const inset = shadowRadius/cellSize
const sides = 12
const circle = Array.from({length:sides},(_,i) => {
  const angle = 2*Math.PI*i/sides
  return [Math.cos(angle),Math.sin(angle)]
})

// Corner ramps fold along a diagonal. Split the footprint at that
// crease before sampling heights so no triangle bridges the fold.
function shadowPatch(out,cell,x,y,points) {
  const h=cell.heights
  function draw(poly) {
    if(poly.length<3) return
    const vertices=poly.map(([s,t])=>[x+s,y+t,cell.at(s,t),-2])
    for(let i=2;i<vertices.length;i++)
      out.push(...vertices[0],...vertices[i-1],...vertices[i])
  }
  if(!h || Math.abs(h[0]+h[2]-h[1]-h[3])<1e-6) return draw(points)
  const distance=h[0]===h[2] ? ([s,t])=>s-t : ([s,t])=>s+t-1
  const positive=[],negative=[]
  let a=points.at(-1), da=distance(a)
  for(const b of points) {
    const db=distance(b)
    if(da*db<0) {
      const t=da/(da-db)
      const cross=[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])]
      positive.push(cross)
      negative.push(cross)
    }
    if(db>=0) positive.push(b)
    if(db<=0) negative.push(b)
    a=b
    da=db
  }
  draw(positive)
  draw(negative)
}

function segment(out,cell,x,y,a,b,phase=-1,shadows=out) {
  const radius = phase<0 ? 1 : [1.2,1.55,1.85,2][phase]
  const du = b[0]-a[0], dv = b[1]-a[1]
  // Keep the four possible axes with the flash so its white core
  // stays visible even when looking almost along the rail.
  const axis = !dv ? 0 : !du ? 1 : du*dv>0 ? 2 : 3
  const material = phase<0 ? -3 : -4-phase-4*axis
  const length = Math.hypot(du,dv)
  const u = du/length, v = dv/length
  const h0 = cell.at(...a), h1 = cell.at(...b)
  const pitch = Math.atan2((h1-h0)*stepSize,length*cellSize)
  const cos = Math.cos(pitch), sin = Math.sin(pitch)

  // Project the full width onto the floor, including the round ends.
  function shadow(p,along,across) {
    return [p[0]+(u*along-v*across)*inset,p[1]+(v*along+u*across)*inset]
  }
  if (phase<0) {
    const left = shadow(a,0,1), right = shadow(a,0,-1)
    const endLeft = shadow(b,0,1), endRight = shadow(b,0,-1)
    shadowPatch(shadows,cell,x,y,[left,right,endRight,endLeft])
  }

  function ring(p,along,r) {
    const h = cell.at(...p)
    return circle.map(([c,s]) => {
      const forward = radius*(along*cos-r*s*sin), side = radius*r*c
      return [x+p[0]+(u*forward-v*side)/cellSize, y+p[1]+(v*forward+u*side)/cellSize,
        h+(lift+radius*(along*sin+r*s*cos))/stepSize, material]
    })
  }
  function connect(first,second) {
    for (let i=0;i<sides;i++) {
      const j=(i+1)%sides
      out.push(...first[i],...first[j],...second[i], ...second[i],...first[j],...second[j])
    }
  }
  const start = ring(a,0,1), end = ring(b,0,1)
  connect(start,end)
  // Hemispheres keep adjoining segments sealed even across slope changes.
  for (const [p,sign,base] of [[a,-1,start],[b,1,end]]) {
    const center = shadow(p,0,0)
    let prev = shadow(p,0,1)
    for (let i=1;phase<0 && i<=sides/2;i++) {
      const [c,s] = circle[i]
      const next = shadow(p,sign*s,c)
      shadowPatch(shadows,cell,x,y,[center,prev,next])
      prev = next
    }
    let last = base
    for (let i=1;i<sides/4;i++) {
      const [c,s] = circle[i]
      const next = ring(p,sign*s,c)
      connect(last,next)
      last = next
    }
    const pole = ring(p,sign,0)[0]
    for (let i=0;i<sides;i++) out.push(...last[i],...last[(i+1)%sides],...pole)
  }
}

export function buildRails(ram,terrain,lines=[],shadows) {
  const out = []
  terrain.cells.forEach((cell,i) => {
    const x = i%terrain.width, y = Math.floor(i/terrain.width)
    const line = interior[ram[0x8390+i]-0x28]
    function rail(a,b) {
      segment(out,cell,x,y,a,b,-1,shadows)
      const u=(a[0]+b[0])/2, v=(a[1]+b[1])/2
      lines.push({cell,x,y,a,b,center:[x+u,y+v,cell.at(u,v)]})
    }
    if (line) rail(midpoints[line[0]],midpoints[line[1]])
    const edges = ram[0x7b90+i]&15
    // At a concave turn the two inset runs end in different cells.
    // Continue them over the supporting corner to a common endpoint.
    // These short joins are visual only, not extra impact candidates.
    for (const dx of [-1,1]) for (const dy of [-1,1]) {
      const vertical=dx<0 ? 8 : 2, horizontal=dy<0 ? 1 : 4
      if (edges&(vertical|horizontal)) continue
      const across=terrain.cell(x+dx,y), along=terrain.cell(x,y+dy)
      if (!across || !along || !(ram[0x7b90+i+dx]&horizontal) ||
          !(ram[0x7b90+i+dy*terrain.width]&vertical)) continue
      const u=dx<0 ? 0 : 1, v=dy<0 ? 0 : 1
      const a=[u,v-dy*inset], b=[u-dx*inset,v], joint=[b[0],a[1]]
      if (Math.abs(across.at(1-u,a[1])-cell.at(...a))>.001 ||
          Math.abs(along.at(b[0],1-v)-cell.at(...b))>.001) continue
      segment(out,cell,x,y,a,joint,-1,shadows)
      segment(out,cell,x,y,joint,b,-1,shadows)
    }
    if (!edges) return
    // Inset perimeter rails just enough to keep their shadow on the
    // ledge. Two sides of a corner must share the same endpoint.
    const left = edges&8 ? inset : 0, right = edges&2 ? 1-inset : 1
    const top = edges&1 ? inset : 0, bottom = edges&4 ? 1-inset : 1
    const corners = [[left,top],[right,top],[right,bottom],[left,bottom]]
    for (let j=0;j<4;j++) if (edges & (1<<j))
      rail(corners[j],corners[(j+1)%4])
    // Round caps leave the outermost corner of a square ledge lit.
    // Complete the footprint on the floor, retaining the rounded tube.
    // The stencil pass merges it with the caps at the same opacity.
    for (let j=0;j<4;j++) if ((edges&(1<<j)) && (edges&(1<<((j+3)%4)))) {
      const [u,v]=corners[j], a=Math.round(u), b=Math.round(v)
      shadowPatch(shadows??out,cell,x,y,[[a,b],[u,b],[u,v],[a,v]])
    }
  })
  return new Float32Array(out)
}

// Four flash frames for each projected direction, in cartridge order.
// Locate the struck rail in the original projection before orbiting.
const impactFrames = [
  0xc9b1,0xc9c0,0xc9cf,0xc9ed, 0xca0b,0xca1a,0xca29,0xca47,
  0xca65,0xca79,0xca8d,0xcabf, 0xcaf1,0xcb05,0xcb19,0xcb4b,
  0xcb7d,0xcb87,0xcb9b,0xcbaf, 0xe125,0xe12f,0xe139,0xe143,
]
export function railFlashes(view,field,lines) {
  const out=[]
  for (const item of view.items) {
    const frame=impactFrames.indexOf(item.layout)
    if (frame<0) continue
    // The vertical layout starts its tiles 12 pixels right of the anchor.
    const px=item.x+signed(view.ram,0x86)+(frame>=20 ? 16 : 0)
    const py=item.y+signed(view.ram,0x88)
    let hit, best=16
    for (const line of lines) {
      const [x,y]=project(field,line.center)
      const distance=Math.hypot(px-x,py-y)
      if (distance<best) { hit=line; best=distance }
    }
    if (!hit) continue
    const {cell,x,y,a,b}=hit, phase=frame%4
    const edge=[.35,.25,.1,0][phase]
    const along=t=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]
    segment(out,cell,x,y,along(edge),along(1-edge),phase)
    item.railFlash=true
  }
  return out.length ? new Float32Array(out) : null
}

// At native resolution the PPU can draw part of a perimeter rail on
// the cliff face. Keep those pixels and the shadow immediately below
// them, without copying any pre-shaded grass or the rest of the wall.
export function maskNativeRails(mask,frame,colors) {
  const pixels = new Uint32Array(frame.buffer,frame.byteOffset,mask.length)
  const palette = new Uint32Array(colors.buffer)
  const green = palette[127]&0xffffff, shadow = palette[124]&0xffffff
  for (let i=0;i<pixels.length;i++) {
    if ((pixels[i]&0xffffff)!==green) continue
    mask[i] = 1
    if (i+256<pixels.length && (pixels[i+256]&0xffffff)===shadow) mask[i+256] = 1
  }
}

