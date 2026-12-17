import { test } from 'node:test'
import assert from 'node:assert/strict'
import { machine } from './harness.js'
import { courseFrame, word } from '../web/console.js'
import { Camera, Terrain, ball, project } from '../web/terrain.js'
import { Obstacles } from '../web/obstacles.js'
import { billboards, GroundShadows, spriteView } from '../web/sprites.js'
import { introInput } from '../web/launch.js'

test('spike pits share a lowered checker lip with no ridge between adjacent cells',()=>{
  const cell={at:()=>2,heights:[2,2,2,2]}
  const terrain=Object.assign(Object.create(Terrain.prototype),{width:2,height:1,cells:[cell,cell]})
  const {openings,vertices}=new Obstacles({0x8390:5,0x8391:5},terrain)
  const floor=terrain.buildMesh(openings)
  for(const [i,ring] of openings) {
    for(const [u,v,dz] of ring) {
      assert.equal(dz,-1/16)
      assert.ok([1/16,1,2-1/16].includes(u+i))
      assert.ok(v===1/16 || v===15/16)
      for(const mesh of [floor,vertices])
        assert.ok(mesh.some((x,j)=>j%4===0 && x===i+u && mesh[j+1]===v && mesh[j+2]===2+dz))
    }
  }
  for(let j=0;j<floor.length;j+=12) {
    if(floor[j+3]===0)
      assert.ok([0,4,8].some(k=>floor[j+k]!==1),'ridge at shared edge')
  }
  assert.equal(terrain.sample(.5,.5),2)
})

test('warp pointers continue the amber bases with a uniform border in every direction',()=>{
  const terrain={width:1,cells:[{at:()=>1}]}
  for(let k=0xb0;k<=0xb8;k++) {
    const {vertices}=new Obstacles({0x8390:k},terrain)
    const layers=[]
    for(let i=0;i<vertices.length;i+=4) {
      // Measure in the plane of the floor before the camera foreshortens it.
      const u=vertices[i],v=vertices[i+1],layer=vertices[i+3]>>8
      const x=32*Math.abs(u+v-1), y=32*Math.abs(u-v)
      layers[layer]??=[]
      layers[layer].push({x,y,sum:x+y})
    }
    const extent=i=>Math.max(...layers[i].flatMap(p=>[p.x,p.y]))
    const border=extent(8)-extent(9)
    const equal=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,'Warp '+k.toString(16)+': '+a+' vs '+b)
    assert.ok(border>0)
    equal((extent(1)-extent(2))/Math.SQRT2,border)
    for(const p of [...layers[8],...layers[9]]) equal(p.sum,extent(2))
    if(k===0xb8) {
      assert.equal(layers[3],undefined)
      continue
    }
    for(const axis of ['x','y']) {
      equal(Math.max(...layers[3].map(p=>p[axis])),extent(8))
      equal(Math.max(...layers[4].map(p=>p[axis])),extent(9))
    }
    equal(Math.min(...layers[4].map(p=>p.sum)),extent(1))
  }
})

test('chevron sides and end caps have a uniform bevel in all four directions',()=>{
  const terrain={width:1,cells:[{at:()=>1}]}
  for(let k=0x10;k<=0x13;k++) {
    const {vertices:v}=new Obstacles({0x8390:k},terrain)
    let sides=0
    const top=new Set(), rim=new Set()
    for(let i=0;i<v.length;i+=12) {
      const ink=v[i+3]&255
      const triangle=[i,i+4,i+8]
      if(ink===100) for(const j of triangle) {
        assert.ok(v[j+2]>1 && v[j+2]<1+1/64,'Shallow relief under a quarter pixel')
        top.add(v.slice(j,j+3).join())
      }
      if(ink!==132 && ink!==99) continue
      sides++
      const floor=triangle.filter(j=>v[j+2]===1)
      assert.ok(floor.length===1 || floor.length===2,'Each bevel triangle spans both heights')
      // The original art shades the upper and left edges (-U) dark green.
      const du=j=>v[j]-v[i], dv=j=>v[j+1]-v[i+1], dz=j=>v[j+2]-v[i+2]
      const a=i+4,b=i+8
      const nx=dv(a)*dz(b)-dz(a)*dv(b), nz=du(a)*dv(b)-dv(a)*du(b)
      assert.ok(nz!==0,'The sides must slope')
      // Divide twice the footprint area by the edge parallel to the
      // stripe. This measures perpendicular width even at the miter.
      const [p,q]=floor.length===2 ? floor : triangle.filter(j=>v[j+2]>1)
      const edge=Math.hypot(v[p]-v[q],v[p+1]-v[q+1])
      const width=32*Math.SQRT2*Math.abs(nz)/edge
      assert.ok(Math.abs(width-1)<1e-5,'Uneven chevron bevel: '+width)
      assert.equal(ink,nx*nz<0 ? 99 : 132)
      for(const j of triangle) if(v[j+2]>1) rim.add(v.slice(j,j+3).join())
    }
    assert.equal(sides,4*6*2,'Six sloping quads per chevron')
    assert.deepEqual(rim,top)
  }
})

function snapshot(core) {
  const size = core._s9xwasm_state_size(), ptr = core._s9xwasm_state_save()
  const bytes = Buffer.from(core.HEAPU8.buffer,ptr,size)
  const chunks = {}
  for (let pos=bytes.indexOf(10)+1; pos<size-11;) {
    const length = Number(bytes.toString('ascii',pos+4,pos+10))
    chunks[bytes.toString('ascii',pos,pos+3)] = bytes.subarray(pos+11,pos+11+length)
    pos += 11+length
  }
  return chunks
}

test('read-only RAM and PPU views match Snes9x serialization', async () => {
  const {game,core,memory} = await machine()
  const checkpoints = new Set([480,1270,1880,2880,3100])
  for (let n=0; n<=3100; n++) {
    const sound = game.step(introInput(n),0,!checkpoints.has(n))
    if (!checkpoints.has(n)) continue
    const state = snapshot(core)
    assert.ok(state.RAM.equals(memory.ram),'WRAM')
    assert.ok(state.VRA.equals(memory.vram),'VRAM')
    assert.ok(state.FIL.subarray(0x2100,0x2140).equals(memory.registers),'PPU registers')
    assert.ok(state.PPU.subarray(64,576).swap16().equals(memory.cgram),'CGRAM')
    assert.ok(state.PPU.subarray(2003,2547).equals(memory.oam),'OAM')
    assert.equal(state.PPU.readUInt16BE(16),word(memory.scroll,0))
    assert.equal(core._s9xwasm_frame_width(),256)
    assert.equal(core._s9xwasm_frame_height(),224)
    assert.ok(sound.length > 0)
    assert.equal(!!courseFrame(memory), n>=2880)
  }
  const field = courseFrame(memory)
  const terrain = new Terrain(memory,field)
  assert.deepEqual(ball(memory.ram),[6.5,3.5,1])
  assert.deepEqual(project(field,ball(memory.ram)),[320,264])
  assert.equal(terrain.sample(6.5,3.5),1)
  assert.equal(terrain.sample(0,0),undefined)
  assert.equal(terrain.sample(3.5,3.5),1.5)
  assert.ok(terrain.vertices.length > 0 && terrain.vertices.every(Number.isFinite))
  assert.equal(terrain.vertices.length%12,0)
})

test('camera facing matches the original aim controls through a full turn',async () => {
  const {game,memory} = await machine()
  for (let n=0;n<=3100;n++) game.step(introInput(n),0,n!==3100)
  const {ram,vram} = memory
  const tee = {...memory,ram:ram.slice(),vram:vram.slice()}
  function checkPose(source,yaw,expected) {
    const view = spriteView(source,yaw)
    const player = view.items.find(item=>item.bucket===1)
    assert.equal(player.layout,word(expected.ram,0x2884+0x182),'Sprite layout at yaw '+yaw)
    assert.deepEqual(view.vram.subarray(0xf800,0xf920),expected.vram.subarray(0xf800,0xf920),
      'Standing tiles at yaw '+yaw)
  }
  for (let i=1;i<=360;i++) {
    // Tap one degree, then wait for the stepping animation to settle.
    game.step(128,0,true)
    for (let j=0;j<15;j++) game.step(0,0,j!==14)
    assert.equal(word(ram,0xd9b4),360-i)
    const yaw=i>180 ? i-360 : i
    checkPose(tee,yaw,memory)
    checkPose(memory,-yaw,tee)
  }
})

test('complete sprite lists while aiming without modifying game memory',async () => {
  const {game,memory} = await machine()
  for (let n=0;n<=3100;n++) game.step(introInput(n),0,n!==3100)
  const {ram,vram} = memory
  const initial = vram.slice()
  spriteView(memory,180)
  assert.deepEqual(vram,initial)
  assert.equal(word(ram,0xd9b4),0)
  let busy=0, last
  for (let i=0;i<240;i++) {
    const view=spriteView(memory,90)
    if (ram[0x4b]&1) {
      busy++
      assert.deepEqual(view.items,last)
    }
    assert.ok(view.items.some(item=>item.bucket===1),'Player missing on frame '+i)
    assert.ok(view.items.some(item=>item.layout===0xb84b),'Tee missing on frame '+i)
    last=view.items
    game.step(i<120 ? 128 : 64,0,i%3===0)
  }
  assert.ok(busy>80,'Did not exercise draw queue rebuilds')
})

test('Demo 9 flyers rise above their own shadows during takeoff and orbit',async () => {
  const {game,memory} = await machine()
  const heights=new Map([[2880,2],[2960,4],[3100,6]])
  for(let n=0;n<=3100;n++) {
    if(n===2660) {
      memory.ram[0x6a5a]=178>>3
      memory.ram[0x6a5e]=178&7
    }
    game.step(introInput(n),0,!heights.has(n))
    if(!heights.has(n)) continue
    const field=courseFrame(memory), terrain=new Terrain(memory,field)
    for(const hd of [false,true]) {
      const view=spriteView(memory,hd ? 125 : -55)
      const pieces=billboards(view,field,terrain,hd)
      const marks=new GroundShadows()
      marks.update(view,field,terrain)
      function check(u,v,h) {
        let body=0,shadow=0
        for(let j=0;j<pieces.length;j+=8) {
          const [x,y,z,face,dx,dy,tile]=pieces.subarray(j,j+7)
          if(x!==u || y!==v) continue
          if(face===0) {
            assert.equal(z,h)
            assert.ok(Math.abs(dx)<=12 && dy<=0)
            body++
          } else if(tile===0x374e) {
            assert.equal(z,terrain.sample(x,y))
            shadow++
          }
        }
        assert.equal(body,6,'All six tiles use the flying center')
        assert.equal(shadow,hd ? 0 : 1,'Only native mode uses shadow sprites')
        const k=4*(Math.floor(v)*field.width+Math.floor(u))
        assert.equal(marks.cells[k],terrain.sample(u,v))
        assert.equal(marks.cells[k+1],8,'One HD shadow under each enemy')
      }
      check(2.5,6.5,heights.get(n))
      if(n===3100) {
        check(2.5,8.5,6)
        check(8.5,6.5,3) // outside the native viewport
      }
    }
  }
})

test('HD shot dots and pins share ground positions across ramps and bounces',async () => {
  const {game,memory}=await machine()
  for(let n=0;n<=3330;n++) {
    if(n===2660) {
      memory.ram[0x6a5a]=37>>3
      memory.ram[0x6a5e]=37&7
    }
    game.step(n===3120||n===3121 ? 16 : introInput(n),0,n!==3100 && n<3327)
    if(n!==3100 && n<3327) continue
    const f=courseFrame(memory), terrain=new Terrain(memory,f)
    const view=spriteView(memory,103), marks=new GroundShadows()
    marks.update(view,f,terrain)
    const pieces=billboards(view,f,terrain,true)
    const dots=[], pins=[]
    for(let i=0;i<pieces.length;i+=8) {
      const [u,v,z,,,dy,tile]=pieces.subarray(i,i+7)
      if([0x3663,0x3662,0x3661,0x3660,0x3064].includes(tile)) dots.push([u,v,z])
      if(tile===0x329e && dy===-8) pins.push([u,v,z])
      assert.ok(![0x300e,0x300d,0x700d,0x700c,0x300c].includes(tile))
    }
    const seen=new Set()
    for(const point of [...dots,...pins]) {
      const [u,v]=point
      const k=4*(Math.floor(u)+f.width*Math.floor(v))
      let found=false
      for(let j=marks.cells[k+2];j<marks.cells[k+3];j++) {
        const i=4*(2048+j)
        if(marks.cells[i]!==u || marks.cells[i+1]!==v || seen.has(j)) continue
        assert.ok(Math.abs(marks.cells[i+2]-terrain.sample(u,v))<1e-5)
        assert.equal(marks.cells[i+3],pins.includes(point) ? 2 : 2.75)
        seen.add(j)
        found=true
        break
      }
      assert.ok(found,'Missing shadow on frame '+n+' at '+[u,v])
    }
    assert.ok(pins.length && dots.length)
    if(n===3330) {
      assert.equal(dots.length,14)
      assert.equal(pins.length,3)
      assert.ok(dots.some(([u,v,z])=>z-terrain.sample(u,v)>5))
      // On this bounce two dots and their shadows share native pixels.
      assert.equal(new Set(dots.map(p=>p[1])).size,14)
    }
  }
})

test('Demo 9 recovery tomato rises above the first airborne enemy',async()=>{
  const {game,memory}=await machine()
  for(let n=0;n<=3530;n++) {
    if(n===2660) {
      memory.ram[0x6a5a]=178>>3
      memory.ram[0x6a5e]=178&7
    }
    let pad=introInput(n)
    if([3180,3181].includes(n)) pad=16
    if([3210,3211,3320,3321,3382,3383].includes(n)) pad=256
    game.step(pad,0,n<3501)
    if(n!==3501 && n!==3530) continue
    const f=courseFrame(memory), terrain=new Terrain(memory,f)
    const pieces=billboards(spriteView(memory,125),f,terrain,true)
    const i=pieces.findIndex((v,j)=>j%8===6 && v===0x3b62)
    assert.ok(i>=6)
    assert.deepEqual([...pieces.slice(i-6,i-2)],[2.5,6.5,n===3501?6.8125:8.125,0])
  }
})

test('A + arrows pans across the ground and returns at constant perspective height',async()=>{
  const {game,memory}=await machine()
  for(let n=0;n<3150;n++) game.step(introInput(n),0,true)
  const camera=new Camera()
  camera.perspective=true
  const terrain=new Terrain(memory,courseFrame(memory,true))
  for(const yaw of [0,125]) {
    camera.reset()
    if(yaw) camera.move(yaw,15,1.25)
    const start=courseFrame(memory,true)
    const view=camera.transform(memory.ram,start,terrain,true)
    const [u,v,h]=view.target
    const [cos,sin]=view.rotation
    for(let n=0;n<=180;n++) {
      // SNES Y (keyboard A) with Down, then Right. Skip alternate
      // presentation frames to check that the origin is latched on time.
      game.step(n<40?34:n<60?130:0,0,n%2===0)
      const f=courseFrame(memory,true)
      const {target,screen}=camera.transform(memory.ram,f,terrain,true)
      assert.equal(target[2],h)
      assert.deepEqual(screen,view.screen)
      const sum=32*(target[0]-u+target[1]-v)
      const diff=32*(target[0]-u-target[1]+v)
      const dx=f.cameraX-start.cameraX, dy=f.cameraY-start.cameraY
      assert.ok(Math.abs(sum*cos-diff*sin-dx)<1e-8)
      assert.ok(Math.abs(sum*sin+diff*cos-2*dy)<1e-8)
      if(n===59) assert.ok(dx>60 && dy>100)
      if(n===180) {
        assert.deepEqual(target,view.target)
        assert.equal(f.panStart,null)
      }
    }
    camera.panY=32
    const drag=camera.transform(memory.ram,courseFrame(memory,true),terrain,true)
    assert.deepEqual(drag.screen,view.screen)
    assert.equal(drag.target[2],h)
    assert.notDeepEqual(drag.target,view.target)
  }
})

test('perspective follows a long warp before the physics position changes',async()=>{
  const {game,memory}=await machine()
  const camera=new Camera()
  camera.move(130,8)
  camera.perspective=true
  let terrain,last
  for(let n=0;n<=3595;n++) {
    if(n===2660) {
      memory.ram[0x6a5a]=37>>3
      memory.ram[0x6a5e]=37&7
    }
    let pad=introInput(n)
    if(n>=3110 && n<3238 && (n-3110)%32<2) pad=1024
    if([3210,3211,3320,3321,3371,3372].includes(n)) pad=256
    game.step(pad,0,n<3400)
    if(n<3400) continue
    const f=courseFrame(memory)
    terrain??=new Terrain(memory,f)
    const {target}=camera.transform(memory.ram,f,terrain,true)
    if(last) assert.ok(Math.hypot(...target.map((p,i)=>p-last[i]))<.32,'Camera jump on frame '+n)
    last=target
    if(n===3500) assert.ok(target[1]>17 && target[1]<18)
    if(n===3580) {
      assert.ok(ball(memory.ram)[1]<4)
      assert.deepEqual(target,[3.5,28.5,3])
      const pieces=billboards(spriteView(memory,130),f,terrain,true)
      assert.ok(pieces.some((x,i)=>i%8===0 && x===3.5 && pieces[i+1]===28.5 && pieces[i+2]===3))
    }
    if(n===3594) assert.deepEqual(target,ball(memory.ram))
  }
})

test('fly shot tracks subpixels in HD and keeps the shadow on the ground',async () => {
  const {game,memory}=await machine()
  const camera=new Camera(), marks=new GroundShadows()
  const path=[]
  let terrain, peak=0
  for(let n=0;n<=3508;n++) {
    let pad=introInput(n)
    if([3110,3111,3150,3151].includes(n)) pad=1024
    if([3180,3181].includes(n)) pad=16
    if([3210,3211,3320,3321,3371,3372].includes(n)) pad=256
    game.step(pad,0,n<3395)
    if(n<3395) continue
    const f=courseFrame(memory)
    terrain ??= new Terrain(memory,f)
    const [u,v,h]=ball(memory.ram)
    const [x,y]=project(f,[u,v,h])
    const native=camera.transform(memory.ram,f,terrain)
    const hd=camera.transform(memory.ram,f,terrain,true)
    assert.deepEqual(native.screen,[x-f.sx,y-f.sy])
    path.push([f.sx,f.sy,x-hd.screen[0],y-hd.screen[1]])
    marks.update(spriteView(memory,0),f,terrain)
    const floor=terrain.sample(u,v)
    peak=Math.max(peak,h-floor)
    assert.deepEqual([...marks.players.slice(0,3)],[u,v,floor])
  }
  assert.ok(peak>4)
  // Compare changes in scroll velocity over the same shot, including
  // its apex where integer scroll can stall for several frames.
  function variation(i) {
    return path.slice(2).reduce((sum,p,k)=>sum+Math.hypot(...[i,i+1].map(d=>
      p[d]-2*path[k+1][d]+path[k][d])),0)
  }
  assert.ok(variation(2)<variation(0)*.2)
})
