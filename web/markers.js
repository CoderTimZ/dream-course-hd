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

// Spin about a fixed axis in course space. Only the projection changes
// when the camera moves, including when looking at the back of a star.
function star(out,[u,v,h],angle,ink) {
  const c=Math.cos(angle), s=Math.sin(angle)
  const tilt=Math.PI/12, ct=Math.cos(tilt), st=Math.sin(tilt)
  function vertex(x,y,z) {
    const right=c*x+s*z, depth=c*z-s*x
    const forward=ct*depth-st*y, up=ct*y+st*depth
    return [u+(right+forward)/64,v+(right-forward)/64,h+(12.8+up)/height]
  }
  const face=sign=>outline.map(([x,y])=>vertex(x,y,sign*.78))
  const front=face(1), back=face(-1)
  for(const side of [front,back]) {
    const sign=side===front ? 1 : -1
    const center=vertex(0,0,sign*3)
    for(let i=0;i<10;i++) {
      const j=(i+1)%10
      const [x,y]=outline[i], [u,v]=outline[j]
      // Blend adjacent cartridge inks as each facet turns past the light.
      const nx=(y-v)*2.22, ny=(u-x)*2.22, nz=sign*(y*u-x*v)
      const light=(ct*ny+st*(c*nz-s*nx)-(c*nx+s*nz))/Math.hypot(nx,ny,nz)
      triangle(out,center,side[i],side[j],ink+Math.max(-1,Math.min(1,(light-.14)*1.65)))
    }
  }
  for(let i=0;i<10;i++) {
    const j=(i+1)%10
    const color=ink-(outline[i][1]+outline[j][1]>0 ? 1 : 2)
    triangle(out,front[i],back[i],back[j],color)
    triangle(out,front[i],back[j],front[j],color)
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
  for(const actor of actors) if(actor.spin!=null) {
    star(out,actor.anchor,actor.spin,actor.layout<0xd281 ? 157 : 173)
  }
  return new Float32Array(out)
}
