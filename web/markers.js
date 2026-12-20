// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
// HD course markers share the multisampled depth buffer with the terrain.
// Coordinates here are unprojected pixels, with 16 screen pixels per
// elevation step at the original 30-degree pitch.
const height=32/Math.sqrt(3)
const ring=Array.from({length:24},(_,i)=>{
  const a=i*Math.PI/12
  return [Math.cos(a),Math.sin(a)]
})
const outline=Array.from({length:10},(_,i)=>{
  const a=i*Math.PI/5, r=i%2 ? 3.65 : 8.35
  return [r*Math.sin(a),r*Math.cos(a)]
})

// Convert camera-relative right, up and depth to the two course diagonals.
function at([u,v,h],[c,s,ct,st],lift) {
  return (x,y,z)=>{
    const forward=z*ct-y*st
    const sum=(x*c+forward*s)/64, diff=(forward*c-x*s)/64
    return [u+sum+diff,v+sum-diff,h+(lift+y*ct+z*st)/height]
  }
}

function triangle(out,a,b,c,ink) {
  out.push(...a,ink,...b,ink,...c,ink)
}

// A circular bead with the cartridge's two-tone, lower-right crescent.
// Join the lit and shaded parts at one elliptical terminator.
function bead(out,point,ink) {
  const vertex=(x,y)=>point((x-y)*1.77,(x+y)*1.77,0)
  let a,b,c
  for(let i=0;i<=12;i++) {
    const [x,y]=ring[i]
    const top=vertex(x,y), middle=vertex(x,-.36*y), bottom=vertex(x,-y)
    if(i) {
      triangle(out,a,top,middle,ink)
      triangle(out,a,middle,b,ink)
      triangle(out,b,middle,bottom,ink===141 ? 139 : ink-1)
      triangle(out,b,bottom,c,ink===141 ? 139 : ink-1)
    }
    a=top
    b=middle
    c=bottom
  }
}

// Revolve the tapered stem and rounded head around the ground contact.
function pin(out,[u,v,h],ink,rotation) {
  const [c,s]=rotation
  let last
  for(const [radius,z,cap] of [[.35,0],[.85,3],[2.75,7.5],[3.5,9],[3.2,10.3,1],[2.3,11,1],[0,11,1]]) {
    const row=ring.map(([x,y])=>[u+radius*(x+y)/64,v+radius*(x-y)/64,h+z/height])
    if(last) for(let i=0;i<ring.length;i++) {
      const j=(i+1)%ring.length
      const light=ring[i][0]*c-ring[i][1]*s
      const color=cap ? ink : ink-(light>.2 ? 1 : 2)
      triangle(out,last[i],last[j],row[j],color)
      triangle(out,last[i],row[j],row[i],color)
    }
    last=row
  }
}

// Both faces meet on one sharp outline. The top point stays on the
// vertical spin axis through the center at every angle.
function star(out,[u,v,h],angle,ink) {
  const c=Math.cos(angle), s=Math.sin(angle)
  function vertex(x,y,z) {
    // In the cartridge's second pose the right point turns toward
    // the viewer (positive depth), and the left point recedes.
    const right=c*x-s*z, forward=c*z+s*x
    return [u+(right+forward)/64,v+(right-forward)/64,h+(12.8+y)/height]
  }
  const edge=outline.map(([x,y])=>vertex(x,y,0))
  const depth=3
  for(const sign of [1,-1]) {
    const center=vertex(0,0,sign*depth)
    for(let i=0;i<edge.length;i++) {
      const j=(i+1)%edge.length
      const [x,y]=outline[i], [u,v]=outline[j]
      // Blend adjacent cartridge inks as each facet turns past the light.
      const nx=(y-v)*depth, ny=(u-x)*depth, nz=sign*(y*u-x*v)
      const light=(ny-(c*nx-s*nz))/Math.hypot(nx,ny,nz)
      triangle(out,center,edge[i],edge[j],ink+Math.max(-1,Math.min(1,(light-.14)*1.65)))
    }
  }
}

const dots=[179,181,183,185,141]
const pins=[157,173,140]
export function markerMesh(path,actors,terrain,rotation) {
  const out=[]
  for(const [{layout},anchor] of path) {
    if(layout<0x8f57) {
      const ink=dots[((layout-0x8f25)/5)%5]
      bead(out,at(anchor,rotation,2.9),ink)
    } else if(layout<0x8f75) {
      const [u,v,h]=anchor
      pin(out,[u,v,terrain.sample(u,v)??h],pins[(layout-0x8f57)/10],rotation)
    }
  }
  for(const actor of actors) {
    if(actor.spin!=null)
      star(out,actor.anchor,actor.spin,actor.layout<0xd281 ? 157 : 173)
    if(actor.twins) {
      const {angle,radius,dy,ink,launch}=actor.twins
      const [u,v,z]=actor.shadow
      const right=launch ? radius : radius*Math.cos(angle)
      const forward=launch ? 0 : -radius*Math.sin(angle)
      const spin=launch ? angle : Math.PI/2-angle
      for(const side of [-1,1])
        star(out,[u+side*(right+forward)/64,v+side*(right-forward)/64,z-dy/16],spin,ink)
    }
  }
  return new Float32Array(out)
}
