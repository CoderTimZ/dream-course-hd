// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
// Course markings use the same unprojected pixel units as the rails.
// The two local axes point right and toward the camera at the home yaw.
// A unit in either direction lies on the floor. Only z adds real relief.
const step = 32/Math.sqrt(3)
const half = 16*Math.SQRT2
const turn = Math.PI/2
const rect = (l,t,r,b) => [[l,t],[r,t],[r,b],[l,b]]
const diamond = r => [[0,-r],[r,0],[0,r],[-r,0]]
const circle = (r,x=0,y=0,n=48) => Array.from({length:n},(_,i) => {
  const a = 4*turn*i/n
  return [x+r*Math.cos(a),y+r*Math.sin(a)]
})
const rotate = (points,a) => points.map(([x,y]) =>
  [x*Math.cos(a)-y*Math.sin(a), x*Math.sin(a)+y*Math.cos(a)])

// Material IDs are live CGRAM indices except for the procedural
// materials below. The layer orders coplanar print without moving it
// off the ground, even at grazing angles.
const sand=128, grass=129, water=130, bank=131, chevronLight=132, spike=133, fabric=134
const warpExitPlate=136, warpShadow=137, exitShadow=138, ventShadow=139

class Tile {
  constructor(out,cell,x,y) {
    this.out=out
    this.cell=cell
    this.x=x
    this.y=y
    this.angle=0
  }

  vertex([x,y,z=0],ink,layer,extend=false) {
    const a = this.angle
    const right=x*Math.cos(a)-y*Math.sin(a), down=x*Math.sin(a)+y*Math.cos(a)
    // Keep the rotated endpoints exactly on the cell at a shared seam.
    let u=.5+(right+down)/64, v=.5+(right-down)/64
    if (!extend) {
      u=Math.max(0,Math.min(1,u))
      v=Math.max(0,Math.min(1,v))
    }
    return [this.x+u,this.y+v,this.cell.at(u,v)+z/step,ink+256*layer]
  }

  // Triangle fan for convex shapes. Relief is relative to the local
  // height plane so belts and other markings follow ramps.
  face(ink,points,layer=1,z=0) {
    const vertices=points.map(([x,y,h=z])=>this.vertex([x,y,h],ink,layer))
    for (let i=2;i<vertices.length;i++) this.out.push(...vertices[0],...vertices[i-1],...vertices[i])
  }

  block(points,base,top,side,ink,layer=1) {
    points.forEach(([x,y],i)=>{
      const [u,v]=points[(i+1)%points.length]
      this.face(side,[[x,y,base],[u,v,base],[u,v,top],[x,y,top]],layer)
    })
    this.face(ink,points,layer,top)
  }

  // Sweep each outward-facing edge from the base to its projected
  // shadow. A translated copy alone leaves gaps under diagonal tips.
  raisedPrint(points,shadow,layer) {
    const dx=.45*Math.sin(this.angle), dy=.45*Math.cos(this.angle)
    points.forEach(([x,y],i)=>{
      const [u,v]=points[(i+1)%points.length]
      if((v-y)*dx>(u-x)*dy)
        this.face(shadow,[[x,y],[u,v],[u+dx,v+dy],[x+dx,y+dy]],layer)
    })
    this.block(points,0,.95,101,100,layer+1)
  }

  stroke(points,width,draw) {
    // Share the miter at each turn. Independent rectangular strokes
    // leave a radial crack between every two segments of a spiral.
    const normals=points.slice(1).map(([u,v],i)=>{
      const [x,y]=points[i], length=Math.hypot(u-x,v-y)
      return [(y-v)/length,(u-x)/length]
    })
    let previous
    points.forEach(([x,y],i)=>{
      const a=normals[i-1]??normals[0], b=normals[i]??normals.at(-1)
      const r=width*.5/(1+a[0]*b[0]+a[1]*b[1])
      const dx=(a[0]+b[0])*r,dy=(a[1]+b[1])*r
      const next=[[x+dx,y+dy],[x-dx,y-dy]]
      if(previous) draw([...previous,next[1],next[0]],i-1)
      previous=next
    })
  }
}

// The tee is normally a six-piece OBJ. Use its live border, white and
// ring colors on a flat diamond centered on the starting cell.
function tee(t) {
  t.face(196,diamond(27))
  t.face(207,diamond(24),2)
  t.face(199,circle(15,0,0,80),3)
  t.face(207,circle(11,0,0,80),4)
}

// On the cartridge the two sides of the arrowhead project to horizontal
// and vertical lines. Work in diagonal pixel units before rotating the disc.
function arrow(t,k) {
  t.angle=Math.PI*.75-(k-0x14)*turn
  const unit=Math.SQRT1_2, border=2, shaft=5, head=9
  t.face(101,circle(16))
  t.face(102,circle(16-border*unit),2)
  const paint=(ink,points,layer)=>t.face(ink,points.map(([x,y])=>[x*unit,y*unit]),layer)
  function silhouette(ink,pad,layer) {
    const width=shaft+pad, base=head-pad, tip=19.5+pad*Math.SQRT2
    paint(ink,rect(-19-pad,-width,base,width),layer)
    paint(ink,[[base,base-tip],[tip,0],[base,tip-base]],layer)
  }
  silhouette(101,border,3)
  silhouette(104,0,4)
  // Align both ends of the forward chevron with the head's shoulders.
  for(const x of [head-16,head]) for(const side of [-shaft,shaft])
    paint(105,[[x-8,side],[x,side],[x+shaft,0],[x+shaft-8,0]],5)
}

function boost(t,k) {
  t.angle=Math.PI*.75-(k-0x18)*turn
  t.face(101,rect(-17,-17,17,17))
  // Clip each stripe to the square. The cartridge scrolls the chevrons
  // by rotating the four palette entries, including the corner colors.
  for (const sign of [-1,1]) for(let i=-2;i<=3;i++) {
    // Anchor the leading tip to the inner edge, keeping the stripe spacing.
    const x=16+(i-2)*8.5
    const poly=[[x,0],[x+8.5,0],[x-7.5,16],[x-16,16]]
    const clipped=[]
    for(let j=0;j<4;j++) {
      const [a,b]=poly[j], [c,d]=poly[(j+1)%4]
      if(a>=-16 && a<=16) clipped.push([a,b*sign])
      for(const edge of [-16,16]) if((a-edge)*(c-edge)<0)
        clipped.push([edge,(b+(d-b)*(edge-a)/(c-a))*sign])
    }
    if(clipped.length>=3) t.face(107+((i+5)&3),clipped,2)
  }
}

export const isWarp=k=>k>=0xb0 && k<=0xb9

function warp(t,k,terrain) {
  // A square plate in floor space leaves four equal amber corners.
  // Floor Y projects at half scale. Offset every edge by one floor pixel.
  const border=1, radius=24, inset=radius-border*Math.SQRT2
  const cornerDepth=5, halfPlate=inset-cornerDepth-border
  t.face(101,diamond(radius))
  t.face(104,diamond(inset),2)
  // Both exit variants use the same red, directionless plate.
  const exit=k>=0xb8
  if(!exit) {
    const sx=[-1,1,1,-1][k&3], sy=[1,1,-1,-1][k&3]
    // A right angle extends past the seam. Check all four
    // terrain triangles before letting the tip cross onto the next cell.
    const x=t.x+(sx+sy)/2, y=t.y+(sx-sy)/2
    const next=x>=0 && x<terrain.width && terrain.cells[y*terrain.width+x]
    const height=t.cell.at(.5,.5)
    const flush=next && next.at(.5,.5)===height &&
      rect(0,0,1,1).every(([u,v])=>next.at(u,v)===height)
    const span=2*(halfPlate+border)-radius, rise=flush ? span : 32-radius
    const inner=span-border*Math.SQRT2*Math.hypot(rise,span)/rise
    function pointer(size,stripe,ink,layer) {
      const p=(along,across)=>[sx*(radius+along+across)/2,sy*(radius+along-across)/2]
      const tip=rise*size/span
      const wing=size*(1-stripe)
      for(const point of [p(tip*stripe,-wing),p(tip,0),p(tip*stripe,wing)])
        t.out.push(...t.vertex(point,ink,layer,flush))
    }
    pointer(span,0,101,3)
    for(let i=0;i<4;i++) pointer(inner,i/4,107+i,4+i)
  }
  function plate(r) {
    const a=inset-r
    return [[-r,-a],[-a,-r],[a,-r],[r,-a],[r,a],[a,r],[-a,r],[-r,a]]
  }
  t.face(101,plate(halfPlate+border),8)
  t.face(exit ? warpExitPlate : 111,plate(halfPlate),9)
  // Preserve one pixel of space between the lettering and the side border.
  warpLabel(t,exit ? exitShadow : warpShadow,(halfPlate-1)/16)
}

// The cartridge label occupies 32 by 5 pixels. Double the vertical
// coordinates on the plate to undo the home camera's foreshortening.
function warpLabel(t,shadow,scale) {
  function print(points) {
    t.raisedPrint(points.map(([x,y])=>[(x-16)*scale,(2*y-4.4)*scale]),shadow,10)
  }
  // W: three equal uprights, two open slots and two distinct feet.
  for(const x of [0,3,6]) print(rect(x,0,x+2,2))
  print(rect(0,2,8,3.75))
  for(const x of [0,4]) print([[x,3.75],[x+4,3.75],[x+3,5],[x+1,5]])

  // A: square opening under a flat, clipped crown.
  print([[10.25,0],[14.75,0],[16,1],[9,1]])
  print(rect(9,1,11.75,5))
  print(rect(13.25,1,16,5))
  print(rect(11.75,3,13.25,4))

  // Raise the R's bowl slightly to make room for a straight diagonal
  // leg while preserving the original five rows at pixel centers.
  for(const x of [17,25]) {
    const y=x===17 ? 2.75 : 3
    print(rect(x,0,x+2.75,5))
    print([[x+2.75,0],[x+5.75,0],[x+7,1],[x+2.75,1]])
    print(rect(x+4.25,1,x+7,y))
    print([[x+2.75,y],[x+7,y],[x+5.75,y+1],[x+2.75,y+1]])
    if(x===17) print([[x+3,3.75],[x+5.75,3.75],[x+7,5],[x+4.25,5]])
  }
}

function vent(t,k,neighbors) {
  const alongU=k===0x1d
  const joined=neighbors.map((n,i)=>n===k && i%2===Number(alongU))
  const first=joined[alongU?3:0], last=joined[alongU?1:2]
  // In the home view the grille repeats every eight diagonal units.
  // Neighboring vents share a bar at the seam and have no end caps.
  const q=half/32, left=first ? -half : -30*q, right=last ? half : 30*q
  const inside=7*q, outside=9*q
  const u=x=>.5+x/(2*half)
  const opening=alongU ? rect(u(left),u(-inside),u(right),u(inside))
    : rect(u(-inside),u(left),u(inside),u(right))
  const well=-step/16
  recess(t,opening,joined,well,[101,101,101,101])
  t.angle=alongU ? Math.PI/4 : -Math.PI/4
  // The rim and bars are flush. A short contact shadow surrounds
  // each dark bar side on the violet bed one native pixel below.
  t.face(102,rect(-half,-outside,half,-inside))
  t.face(102,rect(-half,inside,half,outside))
  if(!first) t.face(102,rect(-half,-inside,left,inside))
  if(!last) t.face(102,rect(right,-inside,half,inside))
  t.face(106,rect(left,-inside,right,inside),1,well)
  for(let i=first?-4:-3;i<=(last?4:3);i++) {
    const x=i*8*q
    const bar=w=>rect(Math.max(x-w,left),-inside,Math.min(x+w,right),inside)
    t.face(ventShadow,bar(q+.3),2,well)
    t.block(bar(q),well,0,101,100,3)
  }
  return opening
}

// The third opening coordinate lowers the lip in terrain height steps.
// Measure the bed from the original surface, independent of the bevel.
function recess(t,opening,connected,z,inks) {
  // Keep the foot directly below the lip. An undercut would receive
  // shadows from above the solid bevel before they reach the opening.
  function edge([u,v,offset=0]) {
    const h=t.cell.at(u,v)
    return [[t.x+u,t.y+v,h+offset],[t.x+u,t.y+v,h+z/step]]
  }
  const rim=opening.map(edge)
  const corners=rect(0,0,1,1).map(edge)
  function wall([a,d],[b,c],ink) {
    for(const p of [a,b,c,c,d,a]) t.out.push(...p,ink)
  }
  for(let i=0;i<4;i++) {
    const j=(i+1)%4, ink=inks[i]
    if(!connected[i]) wall(rim[i],rim[j],ink)
    else if(!opening.miters) {
      // Cap the ends of the rim but leave the opening between cells
      // clear. The end faces are visible at inside corners of a pit.
      if(!connected[(i+3)%4]) wall(corners[i],rim[i],ink)
      if(!connected[j]) wall(rim[j],corners[j],ink)
    }
  }
  // At a reentrant corner the two walls run past the cell boundaries
  // to the common bevel tip.
  for(const [,a,b,c] of opening.miters??[]) {
    wall(edge(a),edge(b),inks[0])
    wall(edge(b),edge(c),inks[1])
  }
}

// A height step projects to 16 native pixels at the home camera.
const recessDepth=step/16
const isGrass=k=>k>=0x10 && k<=0x13
// Initial palette index and stripe direction for each conveyor. Keep
// detection and drawing together so a missing phase can't flatten a belt.
const beltPatterns={
  0x30:[3,-1], 0x31:[0,1], 0x32:[3,1], 0x33:[2,-1],
  0x34:[3,1], 0x35:[3,-1], 0x36:[2,-1], 0x37:[0,1],
  0x38:[0,-1], 0x39:[0,1], 0x3a:[1,1],
}
const isBelt=k=>Object.hasOwn(beltPatterns,k)

function neighborsAt(ram,{width,cells},i) {
  const cell=cells[i], x=i%width
  return [i-width,i+1,i+width,i-1].map((j,n)=>{
    const next=cells[j]
    if(!next || (n===1&&x===width-1) || (n===3&&!x)) return 0
    if(cell.heights[n]!==next.heights[(n+3)%4] ||
       cell.heights[(n+1)%4]!==next.heights[(n+2)%4]) return 0
    return ram[0x8390+j]
  })
}

function diagonalAt(ram,{width,cells},i,corner) {
  const j=i+[-width-1,1-width,width+1,width-1][corner]
  if(cells[j]?.heights[(corner+2)%4]===cells[i].heights[corner]) return ram[0x8390+j]
}

// At course grade, the run and drop of a rear bevel project to
// 32 + 16 pixels per cell at the home camera. Sand has a two-pixel lip.
const sandRun=2/48

// Two joined edges still meet at floor height if the diagonal is missing.
function sandProfile(ram,terrain,i,neighbors) {
  const joined=neighbors.map(k=>k===4)
  const inside=joined.map((side,n)=>side && joined[(n+3)%4] &&
    diagonalAt(ram,terrain,i,n)!==4)
  return {joined,inside}
}

// In height steps, for the HD player and shadow only. The checker beside
// a belt stays at floor level all the way to the tile boundary.
export function recessAt(ram,terrain,u,v) {
  const i=Math.floor(v)*terrain.width+Math.floor(u), k=ram[0x8390+i]
  if(k===4) {
    const distances=[v%1,1-u%1,1-v%1,u%1]
    if(Math.min(...distances)>=sandRun) return sandRun
    const {joined,inside}=sandProfile(ram,terrain,i,neighborsAt(ram,terrain,i))
    let drop=sandRun
    for(let n=0;n<4;n++) {
      if(!joined[n]) drop=Math.min(drop,distances[n])
      if(inside[n]) drop=Math.min(drop,Math.max(distances[n],distances[(n+3)%4]))
    }
    return drop
  }
  if(!isBelt(k)) return 0
  // Only the player and shadow ride this virtual bevel. Keep the
  // actual belt stripes and vertical walls flush with the opening.
  const alongU=runsAlongU(k)
  const across=(alongU ? v : u)%1, along=(alongU ? u : v)%1
  const side=Math.min(across,1-across)-beltEdge
  if(side<=0) return 0
  const drop=Math.min(side,recessDepth/step)
  const end=Math.min(along,1-along)
  if(end>=drop) return drop
  // A continuous run has no lip where two belt tiles meet.
  const {connected}=beltLayout(k,neighborsAt(ram,terrain,i))
  const edge=alongU ? (along<.5 ? 3 : 1) : (along<.5 ? 0 : 2)
  return connected[edge] ? drop : end
}

function sandPatch(t,{joined,inside}) {
  const opening=rect(0,0,1,1)
  const d=sandRun
  const inner=rect(d,d,1-d,1-d)
  const point=([u,v],drop)=>[t.x+u,t.y+v,t.cell.at(u,v)-drop]
  const center=point([.5,.5],d)
  const bed=inner.map(p=>point(p,d))
  const lip=opening.map(p=>point(p,0))
  function triangle(a,b,c,ink) {
    t.out.push(...a,ink,...b,ink,...c,ink)
  }
  function along(a,b,f) {
    return a.map((v,i)=>v+(b[i]-v)*f)
  }
  function slope(side,a,b,c,e) {
    const ink=[87,88,88,85][side]
    if(a!==b) triangle(a,b,c,ink)
    triangle(a,c,e,ink)
  }
  for(let i=0;i<4;i++) {
    const j=(i+1)%4, prev=(i+3)%4
    triangle(center,bed[i],bed[j],sand)
    if(!joined[i]) {
      slope(i,lip[i],lip[j],bed[j],bed[i])
      continue
    }
    // Across an open seam only the ends can slope. At an inside
    // corner the two end triangles meet on the cell diagonal.
    const start=!joined[prev] || inside[i], end=!joined[j] || inside[j]
    const a=point(along(opening[i],opening[j],start ? d : 0),d)
    const b=point(along(opening[j],opening[i],end ? d : 0),d)
    if(start) slope(prev,lip[i],lip[i],a,bed[i])
    if(end) slope(j,lip[j],lip[j],bed[j],b)
    triangle(a,b,bed[j],sand)
    triangle(a,bed[j],bed[i],sand)
  }
  return opening
}

function grassPatch(t,k) {
  // Follow the four floor planes. Only the chevrons have relief.
  const rim=diamond(32)
  for(let i=0;i<4;i++) t.face(grass,[[0,0],rim[i],rim[(i+1)%4]])
  t.angle=Math.PI*.75-(k-0x10)*turn
  for(const x of [-half/2,half/2]) for(const y of [-half/2,half/2])
    chevron(t,x,y)
}

const runsAlongU=k=>k===0x31||k===0x33||k===0x36||k===0x37||k===0x3a
// The flat cartridge belt spans 34 screen columns at home. Its two
// black columns are the exposed one-pixel wall of the recess.
const beltRadius=half*17/32
const beltEdge=.5-beltRadius/(2*half)
function beltLayout(k,neighbors) {
  // On a ramp the belt runs along the gradient. On level ground the
  // low bit selects its axis.
  const alongU=runsAlongU(k)
  const connected=neighbors.map((n,i)=>
    i%2===Number(alongU) && isBelt(n) && runsAlongU(n)===alongU)
  // Exposed ends have a vertical wall at the tile boundary, with no lip.
  const opening=alongU ? rect(0,beltEdge,1,1-beltEdge) : rect(beltEdge,0,1-beltEdge,1)
  return {opening,connected,alongU}
}

function belt(t,k,{alongU},offset) {
  t.angle=alongU ? Math.PI/4 : -Math.PI/4
  const [phase,direction]=beltPatterns[k]
  // Slide full-width bands right up to the fixed end walls. Include
  // the partial stripe entering at either end of this cell.
  for(let i=-1;i<=16;i++) {
    const x=((i-direction*offset)/8-1)*half
    const from=Math.max(x,-half), to=Math.min(x+half/8,half)
    if(to<=from) continue
    const shade=phase+direction*i
    t.face(65+(shade&3),rect(from,-beltRadius,to,beltRadius),256,-recessDepth)
  }
}

// A bed of sixteen tapered spikes. Build each flank in world space
// so tips, bases and gaps are visible from the back and from above.
function spikes(t,neighbors,diagonal) {
  const connected=neighbors.map(n=>n===5)
  function perimeter(inset) {
    const [top,right,bottom,left]=connected.map(join=>join ? 0 : inset)
    return rect(left,top,1-right,1-bottom)
  }
  // Match the course ramps: one height step per cell. At home the rear
  // bevel projects to (32 + 16) / 24 = 2 pixels, level with the first tip.
  const inset=1/24
  const opening=perimeter(inset).map(([u,v])=>[u,v,-inset])
  // Three pits around one solid cell share a square corner. Extend
  // each slope into this cell and meet on the diagonal. Four pits
  // around a point instead leave the entire junction open.
  opening.miters=[]
  for(const [i,[u,v]] of opening.entries()) {
    if(!connected[i] || !connected[(i+3)%4] || diagonal(i)) continue
    const x=u+(u ? -inset : inset), y=v+(v ? -inset : inset)
    opening.miters.push([[u,v,0],[u,y,-inset],[x,y,-inset],[x,v,-inset]])
  }
  // At home the cartridge shows red through 5/32 of the repeating
  // pattern. Allow the perimeter bases to tuck slightly into the wall.
  const radius=4.35
  const z=-7.5*step/16
  recess(t,opening,connected,z,[123,124,123,124])
  t.face(113,opening.map(([u,v])=>[32*(u+v-1),32*(u-v)]),0,z)
  for(let i=0;i<4;i++) for(let j=0;j<4;j++) {
    // The tips repeat every eight by four screen pixels, even across cells.
    const u=(i+.5)/4, v=(j+.5)/4
    const x=32*(u+v-1), y=32*(u-v)
    const rim=circle(radius,x,y,48)
    const tip=[x,y,z+9*step/16]
    for(let n=0;n<rim.length;n++) {
      const next=(n+1)%rim.length
      const a=[...rim[n],z+1], b=[...rim[next],z+1]
      t.face(114,[[...rim[n],z],[...rim[next],z],b,a],0)
      t.face(spike,[a,b,tip],0)
    }
  }
  return opening
}

// One checker is a 32 x 16 diamond in the original view. An inset of
// one floor pixel moves each diagonal tip inward by sqrt(2) pixels.
const buttonHeight=step/16
function button(t,k) {
  const base=k<0x5a?72:k<0x5c?76:92
  t.face(base,diamond(16))
  t.block(diamond(16-Math.SQRT2),0,buttonHeight,base+3,base+2,2)
}

function symbol(t,k,vram) {
  const z=buttonHeight
  if (k<0x5a) {
    if (vram[0x321*32+2]&1) {
      t.face(73,circle(6),3,z)
      for(let i=0;i<8;i++)
        t.face(73,rotate([[7.2,-1],[10,0],[7.2,1]],turn*i/2),3,z)
    } else {
      // Join the two arcs at their intersections. Painting a second disc
      // over the moon would spill past the northeast edge of the switch.
      const distance=2.7*Math.SQRT2
      const chord=(8**2-7.1**2+distance**2)/(2*distance)
      const arc=(radius,shift,start,s)=>{
        const a=start+s*(Math.PI*2-2*start)-Math.PI/4
        return [shift+radius*Math.cos(a),-shift+radius*Math.sin(a)]
      }
      const outer=Math.acos(chord/8), inner=Math.acos((chord-distance)/7.1)
      let a=arc(8,0,outer,0), b=a
      for(let i=1;i<=64;i++) {
        const c=arc(8,0,outer,i/64), d=arc(7.1,2.7,inner,i/64)
        t.face(73,[a,c,d,b],3,z)
        a=c
        b=d
      }
    }
  } else if (k<0x5c) {
    const spiral=vram[0x329*32+8]&1
    if (spiral) {
      const line=[]
      for(let i=0;i<=96;i++) {
        // Start at the open lower-left end, follow the ring round the
        // top, then curl clockwise into the center.
        const s=i/96, a=Math.PI*(.75+3.65*s)
        const r=8-6.55*Math.max(0,(s-.15)/.85)
        line.push([r*Math.cos(a),r*Math.sin(a)])
      }
      t.stroke(line,1.95,p=>t.face(77,p,3,z))
    } else {
      const outer=circle(8+.975,0,0,96), inner=circle(8-.975,0,0,96)
      for(let i=0;i<outer.length;i++) {
        const j=(i+1)%outer.length
        t.face(77,[outer[i],outer[j],inner[j],inner[i]],3,z)
      }
    }
  } else {
    // Compensate for foreshortening in the cartridge view. Join the
    // tapered tip tangentially to the bulb so its sides have no kink.
    const drop=[[0,-8]]
    const start=-Math.asin(6/13)
    for(let i=0;i<=48;i++) {
      const a=start+(Math.PI-2*start)*i/48
      drop.push([4*Math.cos(a),5+6*Math.sin(a)])
    }
    t.face(93,drop,3,z)
    const glint=[]
    for(let i=0;i<=12;i++) {
      const a=i*Math.PI/32
      glint.push([2.35*Math.cos(a),4.5+3.9*Math.sin(a)])
    }
    t.stroke(glint,.96,p=>t.face(94,p,4,z))
    t.face(93,circle(.85,0,-11),3,z)
  }
}

function spinner(t,k,tick) {
  // Rotate a disc cut from the actual checker pattern. At the aligned
  // phase the underlying floor already gives the exact outline and AA.
  if (tick===20) return
  const radius=20.5
  t.face(120,circle(radius,0,0,80))
  t.angle=(k&1?-1:1)*(tick-20)*turn/40
  t.face(115,diamond(16),2)
  // Four neighboring dark checkers meet the center at its corners.
  // Clip their outer edges to the disc.
  const arc=Math.acos(16/(radius*Math.SQRT2))-Math.PI/4
  const tip=[[16,0]]
  for (let i=-4;i<=4;i++) tip.push([radius*Math.cos(arc*i/4),radius*Math.sin(arc*i/4)])
  for (let i=0;i<4;i++) t.face(115,rotate(tip,i*turn),2)
}

function trampoline(t,k,connected) {
  const dark=k<=0x21 ? 81 : 82
  const r=half, patch=r/2-.65
  for(let i=0;i<4;i++) {
    t.angle=Math.PI/4+i*turn
    // Each exposed edge has a flared highlight at both ends. Keep the
    // cloth plain along shared edges of multi-cell trampolines.
    t.face(connected[i] ? dark : fabric+(dark-81),[[-r,-r],[r,-r],[0,0]])
    t.face(dark+1,rect(-patch,-r,patch,-r/2-.65),2)
    if(connected[i]) continue
    // Trace the bowed gap from each corner to the midpoint.
    const steps=16
    for(const side of [-1,1]) {
      const point=(x,y)=>[side*(r-x),y-r]
      let rim=point(0,0), edge=rim
      for(let j=1;j<=steps;j++) {
        const u=j/steps, x=r*u, y=2.6*u*(2-u)
        const nextRim=point(x,0), nextEdge=point(x,y)
        t.face(84,[rim,nextRim,nextEdge,edge],3)
        rim=nextRim
        edge=nextEdge
      }
    }
  }
}

function chevron(t,x,y) {
  const height=.25, width=2, length=9, border=1
  // Align the white stripe with the cartridge at 30 degrees. Translate
  // the whole chevron together so the bevel stays centered on the stripe.
  const shift=height*Math.sqrt(3)
  const tip=x+3*Math.SQRT2+shift*Math.sin(t.angle)
  const center=y+shift*Math.cos(t.angle)
  const arms=length=>{
    const d=length*Math.SQRT1_2
    return [[tip-d,center-d],[tip,center],[tip-d,center+d]]
  }

  // Offset both sides and the ends equally in the plane of the course.
  const base=[]
  t.stroke(arms(length+border),width+2*border,p=>base.push(p))
  t.stroke(arms(length),width,(points,arm)=>{
    const foot=base[arm], top=points.map(([u,v])=>[u,v,height])
    const join=arm===0 ? 2 : 0 // no wall across the miter
    const edges=rotate(points,t.angle)
    for(let i=0;i<4;i++) {
      if(i===join) continue
      const j=(i+1)%4
      // The original dark green runs along the upper and left edges.
      const dx=edges[j][0]-edges[i][0], dy=edges[j][1]-edges[i][1]
      t.face(dx>dy ? 99 : chevronLight,[foot[i],foot[j],top[j],top[i]],2)
    }
    t.face(100,top,3)
  })
}

// The water switch dissolves one pixel of every 8x8 character per tick.
// Count all four bitplanes of a fully submerged character so the HD fade
// follows both directions, even if playback skips the switch press.
export function waterCoverage(vram) {
  let count=0
  for(let i=0x18f*32;i<0x18f*32+16;i+=2) {
    let row=vram[i]|vram[i+1]|vram[i+16]|vram[i+17]
    while(row) {
      row&=row-1
      count++
    }
  }
  return count/64
}

const isPool=k=>k===0x61 || (k>=0x64 && k<=0x6f)
export const poolFrozen=ram=>ram[0x69da]===1
// Liquid and ice meet the bank at the same height. Only ice supports
// shadows at the waterline instead of on the bed underneath.
const waterline=cell=>Math.min(...cell.heights)+.875

export function poolSurface(ram,terrain,u,v) {
  if (!isPool(ram[0x8390+Math.floor(u)+terrain.width*Math.floor(v)])) return null
  const cell=terrain.cell(u,v)
  return cell ? waterline(cell) : null
}

export function shadowHeight(ram,terrain,u,v,floor) {
  if (floor==null || !poolFrozen(ram)) return floor
  return Math.max(floor,poolSurface(ram,terrain,u,v) ?? floor)
}

function pool(t,k,frozen) {
  // Color the submerged portion of each of the four terrain triangles.
  // Clip at the waterline to keep the dry lip and concave corners intact.
  const c=t.cell
  const level=waterline(c)
  const ring=[[0,0],[1,0],[1,1],[0,1]].map(([u,v],i)=>[u,v,c.heights[i]])
  for(let i=0;i<4;i++) {
    const triangle=[ring[i],ring[(i+1)%4],[.5,.5,c.at(.5,.5)]]
    const clipped=[]
    for(let j=0;j<3;j++) {
      const a=triangle[j],b=triangle[(j+1)%3]
      if(a[2]<level) clipped.push(a)
      if((a[2]<level)!==(b[2]<level)) {
        const f=(level-a[2])/(b[2]-a[2])
        clipped.push(a.map((v,n)=>v+f*(b[n]-v)))
      }
    }
    const verts=clipped.map(([u,v,h])=>[t.x+u,t.y+v,frozen ? level : h,256+(k===0x61?water:bank)])
    for(let j=2;j<verts.length;j++) t.out.push(...verts[0],...verts[j-1],...verts[j])
  }
}

export class Obstacles {
  constructor(ram,terrain,frozen=poolFrozen(ram)) {
    this.frozen=frozen
    const out=[], shadowSurfaces=[]
    this.openings=new Map()
    this.moving=[]
    this.state=null
    const {width}=terrain
    const type=i=>ram[0x8390+i]
    terrain.cells.forEach((cell,i)=>{
      const k=type(i), x=i%width, y=Math.floor(i/width)
      const t=new Tile(out,cell,x,y)
      const shallow=k===4 || isBelt(k)
      if(shallow || k===5 || k===0x1c || k===0x1d) {
        const neighbors=neighborsAt(ram,terrain,i)
        const start=out.length
        if(isBelt(k)) {
          const layout=beltLayout(k,neighbors)
          this.hasBelt=true
          this.moving.push({k,cell,x,y,layout})
          // End caps can coincide with a cliff. Give their inward face
          // one depth-bias step and leave the exterior to the stone wall.
          const end=69 | 0x100
          recess(t,layout.opening,layout.connected,-recessDepth,
            layout.alongU ? [69,end,69,end] : [end,69,end,69])
          this.openings.set(i,layout.opening)
        } else if(k===4) {
          this.openings.set(i,sandPatch(t,sandProfile(ram,terrain,i,neighbors)))
        } else if(k===5) {
          const diagonal=corner=>diagonalAt(ram,terrain,i,corner)===5
          this.openings.set(i,spikes(t,neighbors,diagonal))
        } else this.openings.set(i,vent(t,k,neighbors))
        if(shallow) {
          // Player shadows fall directly on this mesh. Keep the separate
          // floor-level surface for trajectory dots and other actors.
          for(let j=start+3;j<out.length;j+=4) out[j]|=0x10000
          // Span just the cutout at the original rolling height. Share
          // its edges with the floor, including on sloped conveyors.
          const rim=this.openings.get(i).map(([u,v])=>[x+u,y+v,cell.at(u,v),0])
          const center=[x+.5,y+.5,cell.at(.5,.5),0]
          for(let j=0;j<4;j++) shadowSurfaces.push(...center,...rim[j],...rim[(j+1)%4])
        }
      } else if(k>=0x20&&k<=0x24) {
        // At +45 degrees the local top edge faces +V.
        const [north,east,south,west]=neighborsAt(ram,terrain,i)
        const connected=[south,east,north,west].map(n=>n>=0x20 && n<=0x24)
        trampoline(t,k,connected)
      } else if(k===0x0c) this.moving.push({k,cell,x,y})
      else if(isGrass(k)) grassPatch(t,k)
      else if(k>=0x14&&k<=0x17) arrow(t,k)
      else if(k>=0x18&&k<=0x1b) boost(t,k)
      else if(k>=0x58 && k<=0x5d) {
        button(t,k)
        this.moving.push({k,cell,x,y})
      } else if(isPool(k)) {
        this.hasWater=true
        pool(t,k,frozen)
      } else if(k>=0x70 && k<=0x77) {
        // All four pairs share the animated checker. Bit zero sets direction.
        this.hasSpinner=true
        this.moving.push({k,cell,x,y})
      } else if(isWarp(k)) warp(t,k,terrain)
      else if(k>=0xc0 && k<=0xc2) {
        // The solid strip uses the arena floor ink. Inset only the two
        // outer ends and the near edge, keeping the joins seamless.
        const left=k===0xc0 ? 1/8 : 0, right=k===0xc2 ? 7/8 : 1
        t.face(118,rect(left,3/32,right,1).map(([u,v])=>[32*(u+v-1),32*(u-v)]))
      }
    })
    this.vertices=new Float32Array(out)
    this.shadowSurfaces=new Float32Array(shadowSurfaces)
  }

  update({vram,spinnerTick=0,beltOffset=0},showTee=true) {
    if(!this.moving.length) return
    const tick=this.hasSpinner ? spinnerTick : 0
    const key=tick*8+(vram[0x321*32+2]&1)*4+(vram[0x329*32+8]&1)*2+Number(showTee)
      +(this.hasBelt ? beltOffset : 0)
    if(key===this.state) return
    this.state=key
    const out=[]
    for(const {k,cell,x,y,layout} of this.moving) {
      const t=new Tile(out,cell,x,y)
      if(k===0x0c) {
        if(showTee) tee(t)
      } else if(layout) belt(t,k,layout,beltOffset)
      else if(k<0x70) symbol(t,k,vram)
      else spinner(t,k,tick)
    }
    return new Float32Array(out)
  }
}
