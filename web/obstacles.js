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
const sand=128, grass=129, water=130, bank=131, chevronLight=132

class Tile {
  constructor(out,cell,x,y) {
    this.out=out
    this.cell=cell
    this.x=x
    this.y=y
    this.angle=0
  }

  vertex([x,y,z=0],ink,layer) {
    const a = this.angle
    const right=x*Math.cos(a)-y*Math.sin(a), down=x*Math.sin(a)+y*Math.cos(a)
    // Keep the rotated endpoints exactly on the cell at a shared seam.
    const u=Math.max(0,Math.min(1,.5+(right+down)/64))
    const v=Math.max(0,Math.min(1,.5+(right-down)/64))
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

  // The WARP letters sit just above their surface.
  // Project the shadow in the same direction for every orientation.
  raisedPrint(points,shadow,layer) {
    const dx=Math.sin(this.angle), dy=Math.cos(this.angle)
    this.face(shadow,points.map(([x,y])=>[x+.45*dx,y+.45*dy]),layer)
    this.block(points,0,.95,shadow,100,layer+1)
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

// A blue disc with a dark keyline and a two-tone directional arrow.
function arrow(t,k) {
  t.angle=Math.PI*.75-(k-0x14)*turn
  t.face(101,circle(16))
  t.face(102,circle(14.6),2)
  t.face(101,rect(-14,-5,5,5),3)
  t.face(101,[[1,-10],[15,0],[1,10]],3)
  t.face(104,rect(-12.5,-3.6,4,3.6),4)
  t.face(104,[[2.3,-7.6],[13,0],[2.3,7.6]],4)
  t.face(105,rect(-9,-3.6,3,0),5)
  t.face(105,[[2.3,-6],[10,0],[2.3,0]],5)
}

function boost(t,k) {
  t.angle=Math.PI*.75-(k-0x18)*turn
  t.face(101,rect(-17,-17,17,17))
  // Clip each stripe to the square. The cartridge scrolls the chevrons
  // by rotating the four palette entries, including the corner colors.
  for (const sign of [-1,1]) for(let i=-2;i<=3;i++) {
    const x=i*8.5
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

function warp(t,k) {
  // The four amber bases and the pointer legs share the same square.
  // Offset its sides by one border width, and the diamond's x+y
  // intercept by sqrt(2) times that width (normal distance on a 45° edge).
  const border=1, outer=16, inner=outer-border
  const leg=8 // 16 native pixels of striped fill in the home projection
  const radius=2*inner-leg, inset=radius-border*Math.SQRT2
  t.face(101,diamond(radius))
  t.face(104,diamond(inset),2)
  if(k!==0xb8) {
    const sx=[-1,1,1,-1][k&3], sy=[1,1,-1,-1][k&3]
    const pointer=(tip,size)=>[[tip*sx,tip*sy],[(tip-size)*sx,tip*sy],[tip*sx,(tip-size)*sy]]
    t.face(101,pointer(outer,2*outer-radius),3)
    for(const [i,size] of [leg,7,5,3].entries()) t.face(107+i,pointer(inner,size),4+i)
  }
  function plate(a) {
    const b=inset-a
    return [[-a,-b],[-b,-a],[b,-a],[a,-b],[a,b],[b,a],[-b,a],[-a,b]]
  }
  t.face(101,plate(outer),8)
  t.face(k===0xb8 ? 109 : 111,plate(inner),9)

  // Raised white strokes with dark sides and a short shadow on the
  // plate. The combined offset reads as one pixel in the home view.
  {
    function path(points) {
      const stroke=points.map(([x,y])=>[(x+.3)*(inner-1)/15.7,y+1.1])
      t.raisedPrint(stroke,101,10)
    }
    path([[-16,-5.6],[-14,-5.6],[-13.3,4],[-15,4]])
    path([[-12.9,-4.2],[-11.2,-4.2],[-11,2.6],[-13.1,2.6]])
    path([[-10.1,-5.6],[-8.1,-5.6],[-9.1,4],[-10.9,4]])
    path([[-14.8,.7],[-12,.7],[-12,2.6],[-12.9,4],[-14.8,4]])
    path([[-12,.7],[-9.4,.7],[-9.4,4],[-11.2,4],[-12,2.6]])
    path([[-8.1,4],[-6.2,-5.5],[-4.4,-5.5],[-5.8,4]])
    path([[-4.4,-5.5],[-2.6,-5.5],[-.7,4],[-3,4]])
    path(rect(-6,-5.5,-2.8,-3.3))
    path(rect(-6,.1,-2.8,2.1))
    for (const x of [0,8.3]) {
      path(rect(x,-5.5,x+2.3,4))
      path([[x+1,-5.5],[x+5.6,-5.5],[x+7.1,-3.5],[x+1,-3.5]])
      path(rect(x+4.8,-3.5,x+7.1,-.4))
      path([[x+1,-.4],[x+7.1,-.4],[x+5.6,1.6],[x+1,1.6]])
    }
    path([[3,1],[5.6,1],[7.5,4],[4.9,4]])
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
    t.face(101,bar(q+.3),2,well)
    t.block(bar(q),well,0,101,100,3)
  }
  return opening
}

// The third opening coordinate lowers the lip in terrain height steps.
// Measure the bed from the original surface, independent of the bevel.
function recess(t,opening,connected,z,inks) {
  function edge([u,v,offset=0]) {
    const x=t.x+u, y=t.y+v, h=t.cell.at(u,v)
    return [[x,y,h+offset],[x,y,h+z/step]]
  }
  const rim=opening.map(edge)
  const corners=rect(0,0,1,1).map(edge)
  function wall([a,d],[b,c],ink) {
    for(const p of [a,b,c,c,d,a]) t.out.push(...p,ink)
  }
  for(let i=0;i<4;i++) {
    const j=(i+1)%4, ink=inks[i]
    if(!connected[i]) wall(rim[i],rim[j],ink)
    else {
      // Cap the ends of the rim but leave the opening between cells
      // clear. The end faces are visible at inside corners of a pit.
      if(!connected[(i+3)%4]) wall(corners[i],rim[i],ink)
      if(!connected[j]) wall(rim[j],corners[j],ink)
    }
  }
}

// A height step projects to 16 native pixels at the home camera.
const recessDepth=step/16
function bunker(t,neighbors) {
  const connected=neighbors.map(n=>n===4)
  const opening=rect(0,0,1,1)
  // Keep a continuous bed across adjoining tiles. Only the perimeter
  // needs vertical faces. Match the four planes of the original cell.
  const lip=opening.map(([u,v])=>[t.x+u,t.y+v,t.cell.at(u,v)])
  const center=[t.x+.5,t.y+.5,t.cell.at(.5,.5)-recessDepth/step,sand]
  const bed=lip.map(([x,y,z])=>[x,y,z-recessDepth/step,sand])
  for(let i=0;i<4;i++) t.out.push(...center,...bed[i],...bed[(i+1)%4])
  recess(t,opening,connected,-recessDepth,[88,88,85,85])
  return opening
}

const runsAlongU=k=>k===0x31||k===0x33||k===0x36||k===0x37||k===0x3a
function belt(t,k,neighbors) {
  // On a ramp the belt runs along the gradient. On level ground the
  // low bit selects its axis. Reverse the color cycle for return belts.
  const alongU=runsAlongU(k)
  const connected=neighbors.map((n,i)=>
    i%2===Number(alongU) && n>=0x30 && n<=0x3a && runsAlongU(n)===alongU)
  const start=connected[alongU?3:0] ? 0 : .02
  const end=connected[alongU?1:2] ? 1 : .98
  const edge=.5-12.5/(2*half)
  const opening=alongU ? rect(start,edge,end,1-edge) : rect(edge,start,1-edge,end)
  const z=-recessDepth
  recess(t,opening,connected,z,[69,69,69,69])
  t.angle=alongU ? Math.PI/4 : -Math.PI/4
  const left=half*(2*start-1), right=half*(2*end-1)
  t.face(69,rect(left,-12.5,right,12.5),1,z)
  const reverse=k===0x30||k===0x33||k===0x36||k===0x38
  const phase={0x30:3,0x31:0,0x32:3,0x33:2,0x34:3,0x36:2,0x37:0,0x38:0,0x3a:1}[k]
  for(let i=0;i<16;i++) {
    const x=(i/8-1)*half
    const shade=phase+(reverse?-i:i)
    t.face(65+(shade&3),rect(Math.max(x,left),-11,Math.min(x+half/8,right),11),2,z)
  }
  return opening
}

// A bed of sixteen tapered spikes. Build each flank in world space
// so tips, bases and gaps are visible from the back and from above.
function spikes(t,neighbors) {
  // Continue the checker down one native pixel at the course's normal
  // ramp grade. Adjacent spikes share a pit without a ridge between them.
  const connected=neighbors.map(n=>n===5)
  const inset=1/16
  const [top,right,bottom,left]=connected.map(join=>join ? 0 : inset)
  const opening=rect(left,top,1-right,1-bottom).map(([u,v])=>[u,v,-inset])
  const z=-11.6
  recess(t,opening,connected,z,[123,124,123,124])
  t.face(113,opening.map(([u,v])=>[32*(u+v-1),32*(u-v)]),1,z)
  for(let i=0;i<4;i++) for(let j=0;j<4;j++) {
    // Center the rows within the bed so the bevel clears the outer bases.
    const u=left+(i+.5)*(1-left-right)/4, v=top+(j+.5)*(1-top-bottom)/4
    const x=32*(u+v-1), y=32*(u-v)
    const foot=circle(4.25,x,y,12), rim=circle(4.05,x,y,12)
    t.block(foot,z,z+1,114,114)
    const tip=[x,y,0]
    const shades=[114,119,122,122,122,119,114,119,122,122,122,119]
    for(let n=0;n<12;n++)
      t.face(shades[n],[[...rim[n],z+1],[...rim[(n+1)%12],z+1],tip],2)
  }
  return opening
}

function button(t,k) {
  const base=k===0x58?72:k<0x5c?76:92
  t.block(diamond(15),0,.8,base,base)
  t.block(diamond(14.4),.8,2.5,base+3,base+2)
}

function symbol(t,k,vram) {
  const z=2.5
  if (k===0x58) {
    if (vram[0x321*32+2]&1) {
      t.face(73,circle(6),2,z)
      for(let i=0;i<8;i++)
        t.face(73,rotate([[7.2,-1],[10,0],[7.2,1]],turn*i/2),2,z)
    } else {
      t.face(73,circle(8),2,z)
      t.face(74,circle(7.1,2.7,-2.7),3,z)
    }
  } else if (k<0x5c) {
    const spiral=vram[0x329*32+8]&1
    const line=[]
    for(let i=0;i<=96;i++) {
      const a=i*4*turn/96*(spiral ? 2.35 : 1)
      const r=spiral ? 1+i*.079 : 8
      line.push([r*Math.cos(a),r*Math.sin(a)])
    }
    t.stroke(line,1.95,p=>t.face(77,p,2,z))
  } else {
    t.face(93,[[0,-9],[3.9,1],[-3.9,1]],2,z)
    t.face(93,circle(4.1,0,2),2,z)
    t.stroke([[2.3,1],[2,3],[1,4]],.9,p=>t.face(94,p,3,z))
    t.face(93,circle(.9,0,-10.9),2,z)
  }
}

// These two bytes distinguish all ten frames of the rotating square.
// Its timing, including when a switch stops it, comes from VRAM.
const spinnerFrames=[0,0x8000,0xe000,0x1e00,0x0700,0x03c0,0x00e0,0x0078,0x0007,0x0001]
function spinner(t,k,frame) {
  // Rotate a disc cut from the actual checker pattern. At the aligned
  // phase the underlying floor already gives the exact outline and AA.
  if (frame===5) return
  t.face(120,circle(20,0,0,80))
  t.angle=(k&1?-1:1)*(frame-5)*turn/10
  t.face(115,diamond(16),2)
  // Four neighboring dark checkers meet the center at its corners.
  // Clip their outer edges to the same 20-unit radius as the disc.
  const arc=Math.acos(16/(20*Math.SQRT2))-Math.PI/4
  const tip=[[16,0]]
  for (let i=-4;i<=4;i++) tip.push([20*Math.cos(arc*i/4),20*Math.sin(arc*i/4)])
  for (let i=0;i<4;i++) t.face(115,rotate(tip,i*turn),2)
}

function trampoline(t,k,connected) {
  const dark=k<=0x21 ? 81 : 82
  const r=half, patch=r/2-.65
  t.angle=Math.PI/4
  t.face(dark,rect(-r,-r,r,r))
  for(let i=0;i<4;i++) {
    t.angle=Math.PI/4+i*turn
    t.face(dark+1,rect(-patch,-r,patch,-r/2-.65),2)
    if(connected[i]) continue
    // The dark gap narrows to nothing where the fabric is secured.
    // Each exposed edge contributes one fold at either end, forming
    // a pair at each corner, even along a multi-cell trampoline.
    t.face(84,[[-r,-r],[r,-r],[r-5,2-r],[5-r,2-r]],3)
    const fold=[[0,0],[2,.8],[9,3.6],[8.6,5.2],[2,2]]
    for(const side of [-1,1])
      t.face(dark+1,fold.map(([x,y])=>[side*(r-x),y-r]),4)
  }
}

function chevron(t,x,y) {
  const height=.2, width=2, length=9, border=1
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

function field(t,k,connected) {
  t.angle=Math.PI/4
  const r=half
  if(k>=0x20) return trampoline(t,k,connected)
  t.face(grass,rect(-r,-r,r,r))
  t.angle=Math.PI*.75-(k-0x10)*turn
  for(const x of [-r/2,r/2]) for(const y of [-r/2,r/2])
    chevron(t,x,y)
}

function pool(t,k) {
  // Color the submerged portion of each of the four terrain triangles.
  // Clip at the waterline to keep the dry lip and concave corners intact.
  const c=t.cell
  const level=Math.min(...c.heights)+.875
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
    const verts=clipped.map(([u,v,h])=>[t.x+u,t.y+v,h,256+(k===0x61?water:bank)])
    for(let j=2;j<verts.length;j++) t.out.push(...verts[0],...verts[j-1],...verts[j])
  }
}

export class Obstacles {
  constructor(ram,terrain) {
    const out=[], shadowSurfaces=[]
    this.openings=new Map()
    this.moving=[]
    this.state=null
    const {width}=terrain
    const type=i=>ram[0x8390+i]
    terrain.cells.forEach((cell,i)=>{
      const k=type(i), x=i%width, y=Math.floor(i/width)
      const t=new Tile(out,cell,x,y)
      if(k===4 || k===5 || k===0x1c || k===0x1d || (k>=0x30&&k<=0x3a)) {
        const neighbors=[i-width,i+1,i+width,i-1].map((j,n)=>{
          const next=terrain.cells[j]
          if(!next || (n===1&&x===width-1) || (n===3&&!x)) return 0
          if(cell.heights[n]!==next.heights[(n+3)%4] ||
             cell.heights[(n+1)%4]!==next.heights[(n+2)%4]) return 0
          return type(j)
        })
        this.openings.set(i,k===4 ? bunker(t,neighbors) : k===5 ? spikes(t,neighbors) :
          k<0x30 ? vent(t,k,neighbors) : belt(t,k,neighbors))
        if(k===4 || k>=0x30) {
          // Span just the cutout at the original rolling height. Share
          // its edges with the floor, including on sloped conveyors.
          const rim=this.openings.get(i).map(([u,v])=>[x+u,y+v,cell.at(u,v),0])
          const center=[x+.5,y+.5,cell.at(.5,.5),0]
          for(let j=0;j<4;j++) shadowSurfaces.push(...center,...rim[j],...rim[(j+1)%4])
        }
      } else if((k>=0x10&&k<=0x13) || (k>=0x20&&k<=0x24)) {
        // At +45 degrees the local top edge faces +V.
        const connected=[i+width,i+1,i-width,i-1].map((j,n)=>{
          if((n===1&&x===width-1)||(n===3&&!x)||!terrain.cells[j]) return false
          return type(j)>=0x20&&type(j)<=0x24
        })
        field(t,k,connected)
      } else if(k===0x0c) this.moving.push({k,cell,x,y})
      else if(k>=0x14&&k<=0x17) arrow(t,k)
      else if(k>=0x18&&k<=0x1b) boost(t,k)
      else if(k===0x58||(k>=0x5a&&k<=0x5d)) {
        button(t,k)
        this.moving.push({k,cell,x,y})
      } else if(k===0x61||(k>=0x64&&k<=0x6f)) pool(t,k)
      else if(k===0x70||k===0x71||k===0x74||k===0x75)
        this.moving.push({k,cell,x,y})
      else if(k>=0xb0&&k<=0xb8) warp(t,k)
    })
    this.vertices=new Float32Array(out)
    this.shadowSurfaces=new Float32Array(shadowSurfaces)
  }

  update(vram,showTee=true) {
    if(!this.moving.length) return
    const frame=spinnerFrames.indexOf(vram[0x306*32]*256+vram[0x307*32])
    const key=frame*8+(vram[0x321*32+2]&1)*4+(vram[0x329*32+8]&1)*2+Number(showTee)
    if(key===this.state) return
    this.state=key
    const out=[]
    for(const {k,cell,x,y} of this.moving) {
      const t=new Tile(out,cell,x,y)
      if(k===0x0c) {
        if(showTee) tee(t)
      } else if(k<0x70) symbol(t,k,vram)
      else spinner(t,k,Math.max(frame,0))
    }
    return new Float32Array(out)
  }
}
