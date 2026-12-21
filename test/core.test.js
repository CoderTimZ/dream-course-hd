// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { machine, rom } from './harness.js'
import { courseFrame, courseIntro, word } from '../web/console.js'
import { buildRails, railFlashes } from '../web/rails.js'
import { Camera, Terrain, ball, project, STEP } from '../web/terrain.js'
import { Obstacles, recessAt } from '../web/obstacles.js'
import { billboards, courseObjects, cupState, GroundShadows, guide, overlayMask, spriteView } from '../web/sprites.js'
import { markerMesh } from '../web/markers.js'
import { coursePalette, palette } from '../web/renderer.js'
import { introInput } from '../web/launch.js'
import { ArtAtlas, atlasWidth } from '../web/art.js'

test('zoomed-out look-ahead scales with the terrain at home and in orbit',()=>{
  const ram=new Uint8Array(0x10000),terrain={cell:()=>true}
  const field={ox:175,oy:86,sx:0,sy:0}
  for(const perspective of [false,true]) for(const yaw of [0,45]) {
    const camera=Object.assign(new Camera(),{perspective,yaw})
    const base=camera.transform(ram,field,terrain,true).screen
    for(const zoom of [.32,.5,.8]) {
      camera.zoom=zoom
      const {screen}=camera.transform(ram,field,terrain,true)
      for(const [i,center] of [128,112].entries())
        assert.ok(Math.abs(screen[i]-center-(base[i]-center)*zoom)<1e-9)
    }
  }
})

test('Course 6 hole 5 keeps the orbit pivot at contact when the hit pause ends',()=>{
  const ram=new Uint8Array(0x10000),d=new DataView(ram.buffer)
  const field={ox:0,oy:568,sx:656,sy:157}
  const terrain={cell:()=>true}
  const camera=Object.assign(new Camera(),{perspective:true,yaw:75,zoom:.5})
  const view=()=>camera.transform(ram,field,terrain,true)
  for(const [addr,value] of [[0x6a0a,65535],[0x91e,873],[0x93e,218],
    [0xd8aa,31074],[0xd8ae,6],[0xd8b2,37452],[0xd8b6,20],[0xd8ba,38748],[0xd8be,2]])
    d.setUint16(addr,value,true)
  assert.deepEqual(view().target,ball(ram))
  ;[31074,6,53046,20,44176,2].forEach((v,i)=>d.setUint16(0xd9f0+2*i,v,true))
  const paused=view()
  d.setUint16(0xd8b2,53046,true)
  d.setUint16(0xd8ba,44176,true)
  assert.deepEqual(paused,view())
})

test('the arena sky ignores transient scroll offsets during impacts',()=>{
  const ram=new Uint8Array(0x20000), scroll=new Uint8Array(36)
  const registers=new Uint8Array(64), vram=new Uint8Array(65536)
  registers[0]=15
  registers[5]=1
  registers[7]=0x51
  registers[8]=0x59
  registers[0x2c]=2
  ram[0x8b91]=1
  ram[0x8b92]=ram[0x8b94]=16
  for(const y of [0,114,0,223,0,50,49,0]) {
    scroll[26]=y
    ram[0xabb2]=184
    assert.equal(courseFrame({ram,vram,registers,scroll}).skyY,1)
    ram[0xabb2]=0
    assert.equal(courseFrame({ram,vram,registers,scroll}).skyY,y+1)
  }
})

test('mini Dededes keep their animation beyond the native draw cutoff only while active',()=>{
  const ram=new Uint8Array(0x20000), words=new Uint16Array(ram.buffer)
  ram[0xabb2]=184
  words[0x86/2]=278
  words[0x88/2]=85
  const items=()=>spriteView({ram,rom},0).items
  for(const [slot,task] of [[0x78,0xdd],[0x58,0xdc]]) {
    ram[0x4e1c+slot]=task
    words[(0x5e1c+slot)/2]=0xc685
    ram[0x5e9c+slot]=3
    words[(0x5f1c+slot)/2]=574
    words[(0x5f9c+slot)/2]=214
    assert.deepEqual(items(),[{layout:0xc685,bucket:3,x:296,y:129}])
    words[(0x5e1c+slot)/2]=0xc6a3
    assert.equal(items()[0].layout,0xc6a3)
    words[(0x5f1c+slot)/2]=573
    assert.deepEqual(items(),[])
    words[(0x5f1c+slot)/2]=574
    words[(0x4e1c+slot)/2]=0xffff
    assert.deepEqual(items(),[])
  }
})

test('the boss drops onto a fixed arena point and its counter stays in the widescreen HUD',()=>{
  const ram=new Uint8Array(0x20000)
  const field={id:184,width:16,height:16,ox:0,oy:296,sx:384,sy:89}
  const terrain={cell:()=>true,sample:()=>undefined}
  const camera=new Camera()
  camera.perspective=true
  const view=camera.transform(ram,field,terrain,true,398)
  ram[0xd8be]=2
  assert.deepEqual(camera.transform(ram,field,terrain,true,398),view)
  ram[0x86]=128
  ram[0x87]=1
  ram[0x88]=89
  const items=[
    {layout:0xc653,bucket:0,x:216,y:192},
    {layout:0xc4f0,bucket:5,x:128,y:24},
    {layout:0xc58b,bucket:5,x:128,y:24},
    {layout:0xc4c8,bucket:9,x:128,y:110},
  ]
  const pieces=billboards({ram,rom,items,gutter:71},field,terrain,true,[])
  const standard=billboards({ram,rom,items},field,terrain,true,[])
  const faces=new Set()
  for(let i=0;i<pieces.length;i+=8) {
    const face=pieces[i+3]
    faces.add(face)
    if(face===1) assert.equal(pieces[i+4]-standard[i+4],71)
    else assert.deepEqual(project(field,pieces.slice(i,i+3)),[512,199])
  }
  assert.deepEqual(faces,new Set([1,-5]))
  const original=billboards({ram,rom,items},field,terrain,false,[])
  assert.ok(original.some((v,i)=>i%8===3 && v===2))
  const marks=new GroundShadows()
  const arena={...terrain,width:16,height:16,cell:()=>({at:()=>3})}
  for(const [layout,radius] of [[0xc4b9,12],[0xc4c8,24]]) {
    const view={ram,rom,items:[{...items[3],layout}]}
    marks.update(view,field,arena,[],true)
    const disc=marks.cells.slice(8192,8196)
    assert.deepEqual(project(field,disc),[512,199])
    assert.equal(disc[3],radius)
    assert.equal(billboards(view,field,arena,true,[]).length,0)
  }
})

test('HD casts a shadow for a grounded standing pose before the tee shadow starts',()=>{
  const ram=new Uint8Array(0x20000), marks=new GroundShadows()
  ram[0xd8ab]=ram[0xd8b3]=128
  ram[0x8390]=0x0c
  const view={ram,rom,items:[{layout:0x9533},{layout:0xb84b}],hdGuide:new Map()}
  const terrain={cell:()=>({at:()=>0}),sample:()=>0,width:1}
  const check=z=>{
    marks.update(view,{width:1},terrain,[],true)
    assert.equal(marks.players[2],z)
  }
  check(0)
  ram[0xd8be]=1
  check(-1)
  ram[0xd8be]=0
  view.items.shift()
  check(-1)
})

test('HD filtering sees the neighboring mirrored tile and transparent padding',()=>{
  const atlas=new ArtAtlas(), vram=new Uint8Array(65536), colors=new Uint32Array(256)
  colors[129]=0xff001122
  colors[130]=0xff332211
  vram[0]=1 // rightmost pixel of tile zero
  vram[33]=1 // rightmost pixel of tile one, mirrored onto the seam
  const pieces=new Float32Array([1,2,3,0,-8,-8,0,8, 1,2,3,0,0,-8,0x4001,8])
  const packed=atlas.pack(pieces,vram,0,colors)
  assert.equal(packed.length,8)
  const origin=packed[6]
  assert.deepEqual([...atlas.pixels.slice(origin+6,origin+10)],[0,colors[129],colors[130],0])
  assert.equal(atlas.pixels[origin-atlasWidth+7],0)
  vram.fill(0)
  atlas.pack(pieces,vram,0,colors)
  assert.equal(atlas.pixels[origin+7],0)
})

test('HD composes the wide HUD in screen order without merging world sprites',()=>{
  const atlas=new ArtAtlas(), vram=new Uint8Array(65536), palette=new Uint32Array(256)
  palette[129]=0xff112233
  palette[130]=0xff445566
  vram[0]=vram[33]=255
  const pieces=new Float32Array([
    20,180,0,1,-71,0,0,8,
    3,4,2,0,0,0,0,8,
    25,180,0,1,-71,0,1,8,
    3,4,3,0,0,0,1,8,
    256,0,0,1,68,0,1,8,
  ])
  const packed=atlas.pack(pieces,vram,0,palette,398)
  assert.equal(packed.length,16)
  assert.equal(packed[2],2)
  assert.equal(packed[10],3)
  const at=(x,y)=>atlas.pixels[(262+y)*atlasWidth+2+x]
  assert.equal(at(24,180),palette[129])
  assert.equal(at(25,180),palette[130])
  assert.equal(at(397,0),palette[130])
  assert.equal(at(398,0),0)
  const ram=new Uint8Array(65536),mask=new Uint8Array(256*224)
  ram[0x17ff]=1
  // Detached star counters plus a pause panel with corners in the same
  // columns. Only the counters should move to the widescreen edges.
  for (const col of [1,2,29,30]) vram[0x7800+2*col]=1
  for (let row=17;row<=22;row++)
    for(let col=2;col<=29;col++) vram[0x7800+2*(32*row+col)]=1
  overlayMask(mask,{ram,vram},{skyX:0,skyY:1},false)
  const frame=new Uint32Array(mask.length).fill(0xffabcdef)
  atlas.background({ram,vram,frame},palette,mask)
  assert.equal(at(8,0),frame[8])
  assert.equal(at(232+142,0),frame[232])
  for (const x of [16,239]) {
    assert.equal(at(x+71,135),frame[8])
    assert.equal(at(x<128 ? x : x+142,135),0)
  }
  assert.equal(at(25,180),palette[130])
  atlas.pack([],vram,0,palette,256)
  assert.equal(at(25,180),0)
  assert.equal(at(397,0),0)
})

test('HD glows advance on game ticks while the original palette stays stepped',async()=>{
  const {game,memory:m,core}=await machine()
  for(let n=0;n<2660;n++) game.step(introInput(n),0,true)
  const size=core._s9xwasm_state_size(), ptr=core._s9xwasm_state_save()
  const state=core.HEAPU8.slice(ptr,ptr+size)
  const rows=new Uint8Array(2048), native=new Uint8Array(1024)
  for(const [id,inks] of [
    [178,[[127,3],[196,4],[113,6],[111,4]]],
    [17,[[109,8],[111,8]]],
    [132,[[74,4],[75,4]]],
    [25,[[77,4],[78,4],[79,4]]],
    [7,[[93,4],[94,4],[95,4]]],
  ]) {
    core.HEAPU8.set(state,ptr)
    assert.ok(core._s9xwasm_state_load(ptr,size))
    m.ram[0x6a5a]=id>>3
    m.ram[0x6a5e]=id&7
    const samples=[]
    for(let n=0;n<340;n++) {
      game.step(0,0,true)
      if(n<220) continue
      palette(m.cgram,native)
      coursePalette(m,rows,false)
      assert.deepEqual(rows.subarray(0,1024),native)
      coursePalette(m,rows,true)
      assert.deepEqual(rows.subarray(1024),native)
      samples.push(new Uint32Array(rows.buffer).slice())
    }
    for(const [ink,ticks] of inks) {
      const i=samples.findIndex((s,j)=>j>0 && s[256+ink]!==samples[j-1][256+ink])
      assert.ok(i>0,'No color change on map '+id+' ink '+ink)
      const run=samples.slice(i-1,i+ticks)
      assert.equal(new Set(run.map(s=>s[ink])).size,ticks+1,'Map '+id+' ink '+ink)
      assert.equal(run.at(-1)[ink],run.at(-1)[256+ink])
    }
  }
})

test('switch faces are one pixel above a flush black checker and contain all artwork',()=>{
  const terrain={width:1,cells:[{at:()=>2}]}
  const vram=new Uint8Array(65536)
  const radius=16-Math.SQRT2
  for(const k of [0x58,0x5a,0x5b,0x5c,0x5d]) {
    const button=new Obstacles({0x8390:k},terrain)
    const base=k===0x58 ? 72 : k<0x5c ? 76 : 92
    const extent=(mesh,i)=>64*Math.max(Math.abs(mesh[i]-.5),Math.abs(mesh[i+1]-.5))
    const mesh=button.vertices
    for(let i=0;i<mesh.length;i+=4) {
      const ink=mesh[i+3]&255
      assert.ok(Math.abs(extent(mesh,i)-(ink===base ? 16 : radius))<.00001)
      if(ink===base) assert.equal(mesh[i+2],2)
      else if(ink===base+2) assert.equal(mesh[i+2],2+1/16)
      else assert.ok(mesh[i+2]===2 || mesh[i+2]===2+1/16)
    }
    for(const state of [0,1]) {
      vram[0x321*32+2]=vram[0x329*32+8]=state
      const art=button.update({vram})
      assert.ok(art.length>0)
      for(let i=0;i<art.length;i+=4) {
        assert.ok(extent(art,i)<radius,'Symbol overhang on '+k)
        assert.equal(art[i+2],2+1/16)
      }
      if(k===0x5a && !state) {
        // Both boundaries of the annulus close at identical vertices.
        assert.deepEqual(art.slice(0,4),art.slice(-20,-16))
        assert.deepEqual(art.slice(20,24),art.slice(-16,-12))
      }
    }
  }
})

test('conveyor stripes reach both walls and only the recess has black edging',()=>{
  for(const [k,across,rise] of [[0x30,0,0],[0x31,1,0],[0x34,0,1],[0x35,0,1],[0x36,1,-1],[0x39,0,-1]]) {
    const at=(u,v)=>2+rise*(across ? u : v)
    const terrain={width:1,cells:[{at}]}
    const art=new Obstacles({0x8390:k},terrain)
    const edges=new Set(art.openings.get(0).map(p=>p[across]))
    assert.deepEqual(edges,new Set([15/64,49/64]))
    assert.deepEqual(new Set(art.openings.get(0).map(p=>p[1-across])),new Set([0,1]))
    const frames=[0,.75,.5,.25].map(beltOffset=>art.update({vram:[],beltOffset}))
    for(const v of [art.vertices,...frames]) for(let i=0;i<v.length;i+=12) {
      const corners=[i,i+4,i+8]
      const drops=new Set(corners.map(j=>at(v[j],v[j+1])-v[j+2]))
      if((v[i+3]&255)===69) {
        assert.deepEqual(drops,new Set([0,1/16]))
        // Only the end caps share a plane with possible cliff walls.
        const axis=1-across
        const cap=corners.every(j=>v[j+axis]===v[i+axis])
        assert.equal(Boolean(v[i+3]&0x100),cap)
        if(cap) {
          // The renderer culls the exterior side of these triangles.
          const delta=(j,c)=>v[i+j+c]-v[i+c]
          const normal=delta(4,across)*delta(8,2)-delta(4,2)*delta(8,across)
          assert.ok(normal*(axis===0 ? 1 : -1)*(.5-v[i+axis])>0)
        }
      } else {
        assert.ok(v[i+3]&0x10000)
        assert.deepEqual(drops,new Set([1/16]))
        assert.deepEqual(new Set(corners.map(j=>v[j+across])),edges)
      }
    }
    for(const v of frames) {
      const inks=v.filter((_,i)=>i%4===3).map(value=>value&255)
      assert.deepEqual(new Set(inks),new Set([65,66,67,68]))
      if(k===0x35 && v===frames[0])
        assert.deepEqual([...inks.filter((_,i)=>i%6===0).slice(0,4)],[68,67,66,65])
      const coords=v.filter((_,i)=>i%4===1-across)
      assert.equal(Math.min(...coords),0)
      assert.equal(Math.max(...coords),1)
    }
  }
})

test('conveyor bands travel a quarter stripe every tick including skipped frames',async()=>{
  const {game,memory}=await machine()
  const art=new Obstacles({0x8390:0x31},{width:1,cells:[{at:()=>1}]})
  let previous
  for(let n=0;n<=3132;n++) {
    if(n===2660) {
      memory.ram[0x6a5a]=44>>3
      memory.ram[0x6a5e]=44&7
    }
    game.step(introInput(n),0,true)
    if(n<3100) continue
    const mesh=art.update(memory)
    // Follow a full black stripe in the middle of the belt. Its leading
    // edge repeats every 16 quarter stripes, including at palette wrap.
    let edge
    for(let i=0;i<mesh.length;i+=24) {
      if(mesh[i]>.25 && word(memory.cgram,2*(mesh[i+3]&255))===0) {
        edge=Math.round(mesh[i]*64)%16
        break
      }
    }
    assert.ok(Number.isInteger(edge))
    if(previous!=null) assert.equal(edge,(previous+1)%16)
    previous=edge
    assert.equal(art.update(memory),undefined)
  }
})

test('the front gold chevron meets both shoulders of every right-angled arrow',()=>{
  const terrain={width:1,cells:[{at:()=>1}]}
  for(const k of [0x14,0x15,0x16,0x17]) {
    const {vertices:v}=new Obstacles({0x8390:k},terrain)
    const along=1-(k&1), sign=k===0x14||k===0x17 ? -1 : 1
    const bands=new Set(), base=new Set()
    let tip=-Infinity, wing=0
    for(let i=0;i<v.length;i+=4) {
      const ink=v[i+3]&255
      const x=sign*(v[i+along]-.5)*64, y=(v[i+1-along]-.5)*64
      if(ink===104) {
        tip=Math.max(tip,x)
        if(Math.abs(y)>5) {
          base.add(x)
          wing=Math.max(wing,Math.abs(y))
        }
      }
      if(ink===105 && Math.abs(y)===5) bands.add([x,y].join())
    }
    assert.deepEqual(base,new Set([tip-wing]))
    for(const y of [-5,5]) {
      assert.ok(bands.has([tip-wing,y].join()))
      assert.ok(bands.has([tip-wing-16,y].join()))
    }
  }
})

test('HD player and shadow follow the recessed bed only inside its edges',()=>{
  const ram=new Uint8Array(0x10000), data=new DataView(ram.buffer)
  const view={ram,rom,items:[0x9533,0x9cf4].map(layout=>({layout,x:0,y:0,bucket:1}))}
  const marks=new GroundShadows()
  const terrain=Object.assign(Object.create(Terrain.prototype),{width:1,height:1})
  data.setInt16(0x880,-1,true) // no second player
  function check(type,u,v,drop,air=0) {
    ram[0x8390]=type
    const at=type===0x34 ? (x,y)=>1+y : ()=>1
    terrain.cells=[{at,heights:[at(0,0),at(1,0),at(1,1),at(0,1)]}]
    const floor=at(u,v)
    data.setUint16(0xd8aa,u*65536,true)
    data.setUint16(0xd8b2,v*65536,true)
    data.setUint16(0xd8ba,Math.round((floor+air)*STEP),true)
    const before=ball(ram)
    for(const hd of [true,false]) {
      const body=billboards(view,terrain,terrain,hd,[])
      const z=Math.fround(before[2]-(hd && !air ? drop : 0))
      assert.ok(body.some((value,j)=>j%8===6 && value===0x31c0 && body[j-4]===z))
    }
    marks.update(view,terrain,terrain,[],true)
    assert.deepEqual([...marks.players.slice(0,3)],[u,v,Math.fround(floor-drop)])
    assert.deepEqual(ball(ram),before)
  }
  for(const type of [0x10,0x11,0x12,0x13]) {
    check(type,.5,.5,0)
    check(type,1/64,.5,0)
    check(type,.5,1-1/64,0)
    check(type,.5,.5,0,.5)
  }
  for(const type of [4,0x30,0x31,0x34]) {
    const drop=type===4 ? 2/48 : 1/16
    check(type,.5,.5,drop)
    check(type,.5,.5,drop,.5)
  }
  // Sample both sides of the sand bed in subpixel increments.
  // The rolling player and shadow follow the grade, even on exit.
  for(let i=0;i<=6;i++) {
    const run=i/128, drop=Math.min(run,2/48)
    check(4,run,.5,drop)
    if(i) check(4,1-run,.5,drop)
    check(4,.5,run,drop,.5)
  }
  check(0x30,.125,.5,0)
  check(0x31,.5,.875,0)
  check(0x34,.5,.015625,1/64)
  check(0x31,.984375,.5,1/64)
  for(let i=0;i<=4;i++) {
    const d=i/64
    check(0x31,d,.5,d)
    check(0x30,.5,d,d)
    check(0x30,15/64+d,.5,d)
    check(0x31,.5,49/64-d,d)
    check(0x31,d,.5,d,.5)
  }
  check(0x14,.5,.5,0)
})

test('virtual conveyor bevels only affect exposed ends',()=>{
  const cell={at:()=>2,heights:[2,2,2,2]}
  const ram=new Uint8Array(0x8392)
  for(const [width,k] of [[2,0x31],[1,0x30]]) {
    const t={width,height:2/width,cells:[cell,cell]}
    ram.fill(k,0x8390)
    const drop=x=>width===2 ? recessAt(ram,t,x,.5) : recessAt(ram,t,.5,x)
    for(const x of [1-1/64,1,1+1/64]) assert.equal(drop(x),1/16)
    ram[0x8391]=0
    assert.equal(drop(1-1/64),1/64)
    assert.equal(drop(1),0)
  }
})

test('sand bevels follow course grade around edges and inside corners',()=>{
  const cell={at:()=>2,heights:[2,2,2,2]}
  const terrain={width:2,height:2,cells:Array(4).fill(cell)}
  const ram=new Uint8Array(0x8394)
  const depth=(u,v)=>recessAt(ram,terrain,u,v)
  ram.fill(4,0x8391)
  assert.equal(depth(1.5,1/64),1/64)
  assert.equal(depth(1.5,1),2/48)
  assert.equal(depth(1,1),0)
  assert.equal(depth(1+1/64,1+1/128),1/64)
  assert.equal(depth(1+1/128,1+1/64),1/64)
  // Cover every orientation of a bend, a strip and a complete junction.
  for(let mask=1;mask<16;mask++) {
    for(let i=0;i<4;i++) ram[0x8390+i]=(mask>>i&1)*4
    const {vertices}=new Obstacles(ram,terrain)
    let area=0
    for(let j=0;j<vertices.length;j+=12) {
      const [x,y,z,ink,a,b,c,,p,q,r]=vertices.subarray(j,j+12)
      const det=(a-x)*(q-y)-(p-x)*(b-y)
      assert.ok(det>0)
      area+=det/2
      const du=((c-z)*(q-y)-(r-z)*(b-y))/det
      const dv=((r-z)*(a-x)-(c-z)*(p-x))/det
      const grade=(ink&255)===128 ? 0 : 1
      assert.ok(Math.abs(Math.hypot(du,dv)-grade)<.0001)
      // Each bevel spans the entire two-pixel lip in a single color.
      if(grade) {
        assert.equal(Math.max(z,c,r),2)
        assert.equal(Math.min(z,c,r),Math.fround(2-2/48))
      }
      const drop=depth((x+a+p)/3,(y+b+q)/3)
      assert.ok(Math.abs(2-(z+c+r)/3-drop)<1e-6)
    }
    assert.ok(Math.abs(area-ram.subarray(0x8390).filter(k=>k===4).length)<1e-6)
  }
})

test('spike bevels match the course ramps and place the first tip half a pixel below the inner lip',()=>{
  const cell={at:()=>2,heights:[2,2,2,2]}
  const terrain=Object.assign(Object.create(Terrain.prototype),{width:2,height:1,cells:[cell,cell]})
  const {openings,vertices}=new Obstacles({0x8390:5,0x8391:5},terrain)
  const floor=terrain.buildMesh(openings)
  const screenY=point=>project({ox:0,oy:0},point)[1]
  for(const [i,ring] of openings) {
    for(const [u,v,dz] of ring) {
      // Every exposed side drops one height step per cell of run.
      assert.ok(Math.abs(Math.min(v,1-v)+dz)<1e-6)
      if(i+u!==1) assert.ok(Math.abs(Math.min(u,1-u)+dz)<1e-6)
      for(const mesh of [floor,vertices])
        assert.ok(mesh.some((x,j)=>j%4===0 && x===Math.fround(i+u) &&
          mesh[j+1]===Math.fround(v) && mesh[j+2]===Math.fround(2+dz)))
    }
  }
  const [u,v,dz]=openings.get(0)[3]
  const bottom=screenY([u,v,2+dz])
  assert.ok(Math.abs(bottom-screenY([0,1,2])-2)<1e-6)
  const tips=new Set()
  let firstTip=Infinity
  for(let j=0;j<vertices.length;j+=4) {
    if(vertices[j+3]===114) {
      const x=vertices[j], y=vertices[j+1]
      const dx=x-(Math.floor(x*4)+.5)/4, dy=y-(Math.floor(y*4)+.5)/4
      assert.ok(Math.abs(Math.hypot(dx,dy)-4.35/(32*Math.SQRT2))<1e-6)
    }
    if(vertices[j+3]!==133 || vertices[j+2]!==2+1.5/16) continue
    firstTip=Math.min(firstTip,screenY(vertices.subarray(j,j+3)))
    tips.add(vertices.slice(j,j+2).join())
  }
  assert.ok(Math.abs(firstTip-bottom-.5)<1e-6)
  assert.equal(tips.size,32)
  for(let x=0;x<8;x++) for(let y=0;y<4;y++)
    assert.ok(tips.has([(x+.5)/4,(y+.5)/4].join()))
  for(let j=0;j<floor.length;j+=12) {
    if(floor[j+3]===0)
      assert.ok([0,4,8].some(k=>floor[j+k]!==1),'ridge at shared edge')
  }
  assert.equal(terrain.sample(.5,.5),2)
})

test('three spike beds share a mitered rim and four leave the center open',()=>{
  const cell={at:()=>2,heights:[2,2,2,2]}
  const terrain=Object.assign(Object.create(Terrain.prototype),{width:2,height:2,cells:Array(4).fill(cell)})
  for(let solid=-1;solid<4;solid++) {
    const ram=new Uint8Array(0x8400)
    ram.fill(5,0x8390,0x8394)
    if(solid>=0) ram[0x8390+solid]=0
    const {vertices,openings}=new Obstacles(ram,terrain)
    const floor=terrain.buildMesh(openings)
    const wallsAt=(x,y,z)=>{
      const inks=new Set()
      for(let i=0;i<vertices.length;i+=4) {
        const ink=vertices[i+3]
        if((ink===123 || ink===124) && vertices[i]===Math.fround(x) &&
           vertices[i+1]===Math.fround(y) && vertices[i+2]===Math.fround(z)) inks.add(ink)
      }
      return inks
    }
    assert.equal(wallsAt(1,1,2).size,0,'no cap across the corner')
    if(solid<0) {
      assert.ok(!floor.some((x,i)=>i%4===0 && x===1 && floor[i+1]===1 && floor[i+2]>0))
      continue
    }
    const du=(solid&1 ? -1 : 1)/24, dv=(solid&2 ? -1 : 1)/24
    const x=1+du,y=1+dv,z=2-1/24
    assert.equal(wallsAt(x,y,z).size,2)
    assert.equal(wallsAt(x,y,2-7.5/16).size,2)
    // The two slopes share both ends of the diagonal.
    let joined=0
    for(let i=0;i<floor.length;i+=12) {
      const has=(a,b,c)=>[i,i+4,i+8].some(j=>floor[j]===Math.fround(a) &&
        floor[j+1]===Math.fround(b) && floor[j+2]===Math.fround(c))
      if(has(1,1,2) && has(x,y,z)) joined++
    }
    assert.equal(joined,2)
  }
})

test('rail impacts follow connected bends but stop at exposed ends and height gaps',()=>{
  const field={ox:0,oy:0}
  const flat={at:()=>1}
  const hit={cell:flat,x:0,y:0,a:[.5,0],b:[.5,1],center:[.5,.5,1]}
  const [x,y]=project(field,hit.center)
  const item={layout:0xca47,x,y}
  const railHits=new Map([[0,{x,y,players:[[2,2],[.49,.94]]}]])
  const view={ram:new Uint8Array(256),items:[item],railHits}
  const next={...hit,y:1,center:[.5,1.5,1]}
  const range=lines=>{
    const mesh=railFlashes(view,field,lines)
    const coords=mesh.filter((_,i)=>i%4===1)
    // The last phase has round caps two floor pixels wide in radius.
    const cap=2/(32*Math.SQRT2)
    return [Math.min(...coords)+cap,Math.max(...coords)-cap].map(v=>Math.round(100*v))
  }
  assert.deepEqual(range([hit]),[44,100])
  assert.deepEqual(range([hit,{...next,cell:{at:()=>2}}]),[44,100])
  // The remaining .44 runs diagonally, adding .44 / sqrt(2) on each axis.
  assert.deepEqual(range([hit,{...next,b:[1,.5]}]),[44,131])
  assert.deepEqual(range([hit,{...next,a:[1,.5],b:[.5,0]}]),[44,131])
  assert.deepEqual(range([hit,{...next,cell:{at:(u,v)=>1+v}}]),[44,144])
  assert.deepEqual(range([hit,{...next,a:next.b,b:next.a}]),[44,144])
})

test('rail flash travels through both short links at an inside corner',()=>{
  const terrain=Object.assign(Object.create(Terrain.prototype),{
    width:2,height:2,cells:Array.from({length:4},()=>({at:()=>1}))
  })
  const lines=[]
  buildRails({0x7b91:4,0x7b92:2},terrain,lines,[])
  const field={ox:0,oy:0}
  const center=lines.find(line=>line.x===1).center
  const [x,y]=project(field,center)
  const railHits=new Map([[0,{x,y,players:[[1.06,center[1]]]}]])
  const mesh=railFlashes({ram:[],items:[{layout:0xca47,x,y}],railHits},field,lines)
  const extent=Math.max(...mesh.filter((_,i)=>i%4===1))
  const inset=1-center[1], cap=2/(32*Math.SQRT2)
  assert.ok(Math.abs(extent-(1+.44-2*inset+cap))<1e-6)
})

test('rail shadows follow cross slopes and diagonal creases across their full width',()=>{
  for(const at of [(u,v)=>v,(u,v)=>Math.max(0,u-v),(u,v)=>Math.min(1,u+v)]) {
    const cell={at,heights:[at(0,0),at(1,0),at(1,1),at(0,1)]}
    const shadows=[]
    buildRails({0x7b90:15},{width:1,cells:[cell]},[],shadows)
    assert.ok(shadows.length>0)
    for(let i=0;i<shadows.length;i+=12) {
      const mean=j=>(shadows[i+j]+shadows[i+j+4]+shadows[i+j+8])/3
      assert.ok(Math.abs(mean(2)-at(mean(0),mean(1)))<1e-6)
    }
  }
})

test('rail shadows fill exterior corners and inside joins respect cliff height',()=>{
  const t=Object.assign(Object.create(Terrain.prototype),{
    width:2,height:2,cells:Array.from({length:4},()=>({at:()=>1}))
  })
  const shadows=[],lines=[]
  buildRails({0x7b90:9},t,lines,shadows)
  assert.ok(shadows.some((x,i)=>i%4===0 && x===0 && shadows[i+1]===0))
  const edges={0x7b91:8,0x7b92:1}
  // Compare the rails alone. The cliff also clips the shadow caps.
  const joined=buildRails(edges,t,[],[])
  t.cells[3]={at:()=>2}
  const separate=buildRails(edges,t,[],[])
  assert.equal(joined.length,2*separate.length)
})

test('rail tips stop casting at a drop even with a floor directly below',()=>{
  const top={at:()=>3}
  const terrain=Object.assign(Object.create(Terrain.prototype),{
    width:2,height:1,cells:[top]
  })
  function footprint(neighbor) {
    terrain.cells[1]=neighbor
    const shadows=[]
    buildRails({0x7b90:1},terrain,[],shadows)
    return shadows
  }
  const cliff=footprint(undefined)
  assert.equal(Math.max(...cliff.filter((_,i)=>i%4===0)),1)
  assert.deepEqual(footprint({at:()=>2}),cliff)
  const ramp=footprint({at:u=>3-u})
  assert.ok(ramp.some((u,i)=>i%4===0 && u>1))
  for(let i=0;i<ramp.length;i+=4)
    assert.ok(Math.abs(ramp[i+2]-(3-Math.max(0,ramp[i]-1)))<1e-6)
})

test('trampolines only share fabric across matching edges',()=>{
  const cell=h=>({at:()=>h,heights:[h,h,h,h]})
  function border(width,cells) {
    const {vertices}=new Obstacles({0x8390:0x20,0x8391:0x21},{width,cells})
    return vertices.filter((v,i)=>i%4===3 && (v&255)===84).length
  }
  const single=border(1,[cell(1)])
  assert.ok(single>0)
  for(const width of [1,2]) {
    assert.equal(border(width,[cell(1),cell(2)]),2*single)
    assert.equal(border(width,[cell(1),cell(1)]),1.5*single)
  }
})

test('the leading boost chevron meets the border at a single point in every direction',()=>{
  for(let k=0x18;k<=0x1b;k++) {
    const {vertices}=new Obstacles({0x8390:k},{width:1,cells:[{at:()=>1}]})
    const angle=Math.PI*.75-(k-0x18)*Math.PI/2
    let tip=false
    for(let i=0;i<vertices.length;i+=4) {
      if((vertices[i+3]&255)!==109) continue
      const x=32*(vertices[i]+vertices[i+1]-1), y=32*(vertices[i]-vertices[i+1])
      if(Math.abs(x*Math.cos(angle)+y*Math.sin(angle)-16)<1e-5) {
        assert.ok(Math.abs(y*Math.cos(angle)-x*Math.sin(angle))<1e-5)
        tip=true
      }
    }
    assert.ok(tip)
  }
})

test('both day and night switch codes follow the live sun and moon tiles',()=>{
  const terrain={width:1,cells:[{at:()=>0}]}
  const switches=[0x58,0x59].map(k=>new Obstacles({0x8390:k},terrain))
  assert.ok(switches[0].vertices.length)
  assert.deepEqual(switches[0].vertices,switches[1].vertices)
  const vram=new Uint8Array(65536)
  const moon=switches.map(s=>s.update({vram}))
  vram[0x321*32+2]=1
  const sun=switches.map(s=>s.update({vram}))
  assert.deepEqual(...moon)
  assert.deepEqual(...sun)
  assert.notDeepEqual(moon[0],sun[0])
})

test('all four rotating checker pairs share the two animation directions',()=>{
  const terrain={width:1,cells:[{at:()=>0}]}
  const draw=k=>new Obstacles({0x8390:k},terrain).update({vram:[],spinnerTick:12})
  const pair=[draw(0x70),draw(0x71)]
  assert.notDeepEqual(...pair)
  for(let k=0x72;k<=0x77;k++) assert.deepEqual(draw(k),pair[k&1])
})

test('solid floor strips have inset ends and continuous interior seams',()=>{
  const terrain={width:3,cells:Array.from({length:3},()=>({at:()=>5}))}
  const {vertices}=new Obstacles({0x8390:0xc0,0x8391:0xc1,0x8392:0xc2},terrain)
  assert.equal(vertices.length,3*6*4)
  for(let i=0;i<3;i++) {
    const xs=vertices.slice(i*24,i*24+24).filter((_,j)=>j%4===0)
    assert.equal(Math.min(...xs),i===0 ? .125 : i)
    assert.equal(Math.max(...xs),i===2 ? 2.875 : i+1)
  }
})

test('warp pointers continue the amber bases with a uniform border in every direction',()=>{
  // Flat center with a downhill ramp on every side.
  const floor=(u,v)=>1-Math.max(0,1-u,u-2,1-v,v-2)
  const terrain={width:3,cells:Array.from({length:9},(_,i)=>({
    at:(u,v)=>floor(u+i%3,v+Math.floor(i/3))
  }))}
  for(let k=0xb0;k<=0xb9;k++) {
    const {vertices}=new Obstacles({0x8394:k},terrain)
    const layers=[]
    for(let i=0;i<vertices.length;i+=4) {
      // Measure in the plane of the floor before the camera foreshortens it.
      const u=vertices[i],v=vertices[i+1],layer=vertices[i+3]>>8
      const x=32*Math.abs(u+v-3), y=32*Math.abs(u-v)
      if(layer<=9) assert.equal(vertices[i+2],floor(u,v))
      layers[layer]??=[]
      layers[layer].push({x,y,sum:x+y})
    }
    const extent=(i,axis)=>Math.max(...layers[i].map(p=>p[axis]))
    const equal=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,'Warp '+k.toString(16)+': '+a+' vs '+b)
    equal(2*extent(1,'x'),48)
    equal(extent(1,'y'),24)
    equal(extent(9,'x')-extent(11,'x'),1)
    for(const p of [...layers[8],...layers[9]]) equal(p.sum,extent(2,'x'))
    for(const axis of ['x','y']) {
      equal(extent(2,axis)-extent(8,axis),5)
      equal((extent(1,axis)-extent(2,axis))/Math.SQRT2,1)
      equal(extent(8,axis)-extent(9,axis),1)
      if(k>=0xb8) continue
      equal(extent(3,axis),extent(8,axis))
      assert.ok(extent(4,axis)<extent(9,axis))
    }
    if(k>=0xb8) assert.equal(layers[3],undefined)
    else {
      equal(Math.min(...layers[4].map(p=>p.sum)),24)
      equal(Math.max(...layers[3].map(p=>p.sum)),32)
      const tip=Math.max(...layers[4].map(p=>p.sum))
      const span=2*extent(8,'x')-24
      equal((32-tip)*span/Math.hypot(8,span)/Math.SQRT2,1)
      for (const j of [5,6,7]) {
        equal(Math.max(...layers[j].map(p=>p.sum)),tip)
        equal(Math.min(...layers[j].map(p=>p.sum)),24+(tip-24)*(j-4)/4)
      }
    }
  }
})

test('only a flush flat landing extends the warp pointer to a right angle',()=>{
  const flat={at:()=>1}
  for(let k=0xb0;k<0xb8;k++) {
    const direction=k&3, axis=1-direction%2
    const sign=[-1,1,1,-1][direction]
    for(const next of [flat,undefined,{at:()=>2},{at:()=>0},{at:(u,v)=>1+u-v}]) {
      const cells=Array(9).fill(flat)
      cells[4+[-3,1,3,-1][direction]]=next
      const {vertices:v}=new Obstacles({0x8394:k},{width:3,cells})
      const tips=[]
      for(let i=0;i<v.length;i+=4) {
        const layer=v[i+3]>>8
        if(layer<3 || layer>7) continue
        assert.equal(v[i+2],1)
        const along=sign*(v[i+axis]-1.5)*64
        tips[layer]=Math.max(tips[layer]??0,along)
      }
      const fullTip=2*(24-Math.SQRT2-5)
      assert.ok(Math.abs(tips[3]-(next===flat ? fullTip : 32))<1e-5)
      if(next===flat) for(const layer of [4,5,6,7]) assert.ok(Math.abs(tips[layer]-(fullTip-2))<1e-5)
    }
  }
})

test('chevron sides and end caps have a uniform bevel in all four directions',()=>{
  const terrain={width:1,cells:[{at:()=>1}]}
  const bed=1
  for(let k=0x10;k<=0x13;k++) {
    const {vertices:v,openings,shadowSurfaces}=new Obstacles({0x8390:k},terrain)
    assert.equal(openings.size,0)
    assert.equal(shadowSurfaces.length,0)
    let sides=0
    const top=new Set(), rim=new Set()
    for(let i=0;i<v.length;i+=12) {
      const ink=v[i+3]&255
      const triangle=[i,i+4,i+8]
      if(ink===129) for(const j of triangle) assert.equal(v[j+2],bed)
      if(ink===100) for(const j of triangle) {
        assert.equal(v[j+2],Math.fround(bed+.25*Math.sqrt(3)/32),'Quarter-pixel chevron relief')
        top.add(v.slice(j,j+3).join())
      }
      if(ink!==132 && ink!==99) continue
      sides++
      const floor=triangle.filter(j=>v[j+2]===bed)
      assert.ok(floor.length===1 || floor.length===2,'Each bevel triangle spans both heights')
      // The original art shades the upper and left edges (-U) dark green.
      const du=j=>v[j]-v[i], dv=j=>v[j+1]-v[i+1], dz=j=>v[j+2]-v[i+2]
      const a=i+4,b=i+8
      const nx=dv(a)*dz(b)-dz(a)*dv(b), nz=du(a)*dv(b)-dv(a)*du(b)
      assert.ok(nz!==0,'The sides must slope')
      // Divide twice the footprint area by the edge parallel to the
      // stripe. This measures perpendicular width even at the miter.
      const [p,q]=floor.length===2 ? floor : triangle.filter(j=>v[j+2]>bed)
      const edge=Math.hypot(v[p]-v[q],v[p+1]-v[q+1])
      const width=32*Math.SQRT2*Math.abs(nz)/edge
      assert.ok(Math.abs(width-1)<1e-5,'Uneven chevron bevel: '+width)
      assert.equal(ink,nx*nz<0 ? 99 : 132)
      for(const j of triangle) if(v[j+2]>bed) rim.add(v.slice(j,j+3).join())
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

test('RAM and PPU views match Snes9x and audio keeps pace with NTSC video', async () => {
  const {game,core,memory} = await machine()
  const checkpoints = new Set([480,1270,1880,2880,3100])
  let samples=0
  for (let n=0; n<=3100; n++) {
    const sound = game.step(introInput(n),0,!checkpoints.has(n))
    samples+=sound.length/2
    if (!checkpoints.has(n)) continue
    // Include skipped video frames. The mixer buffers a few milliseconds
    // on startup, but its output must keep pace with the NTSC clock.
    assert.ok(Math.abs(samples/48000-(n+1)/game.hz)<.005,'Audio drift at frame '+n)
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
  for (let n=0;n<=3100;n++) {
    game.step(introInput(n),0,n!==3100)
    if(n<2866 || n>2898) continue
    // The landing pose uses standing tiles for 32 ticks before the
    // first aim. It should face the viewer for that entire interval.
    const displayed=memory.displayRam
    for(const yaw of [-90,125,180]) {
      const view=spriteView(memory,yaw,displayed)
      const player=view.items.find(o=>o.layout===0x9533 || o.layout===0x9563)
      assert.ok(player)
      if(n<2898) {
        assert.equal(player.layout,0x9533)
        assert.deepEqual(view.vram.subarray(0xf800,0xf920),memory.vram.subarray(0xf800,0xf920))
      } else {
        assert.notDeepEqual(view.vram.subarray(0xf800,0xf920),memory.vram.subarray(0xf800,0xf920))
      }
    }
  }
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

test('camera rotation separates UFO steering, hull banking and sinking for both players',()=>{
  for (const player of [0,2]) {
    const ram=new Uint8Array(65536), words=new Uint16Array(ram.buffer)
    const vram=new Uint8Array(65536), at=player ? 0xfc00 : 0xf800
    const memory={ram,rom,vram,registers:[0,3]}
    const base=0x2884/2, hull=player ? 0xa5e1 : 0xa53c
    const face=p=>word(rom,(player ? 0x492f3 : 0x49295)+2*p)
    ram[0x1803]=player
    ram[0x2884+0x180]=4
    words[base]=hull+0x21
    ram[0xd75e+player]=1
    vram.set(rom.subarray(0x7b904,0x7b9a4),at)
    vram.set(rom.subarray(0x7b9a4,0x7ba24),at+512)
    const before=vram.slice()
    const poses=[39,40,35,35,35,36,37,38]
    for (const [dir,phase] of poses.entries()) {
      ram[0xd75a+player]=dir
      ram[0xb7e+player]=phase
      words[base+1]=face(phase)
      for (let i=-4;i<=4;i++) {
        const view=spriteView(memory,i*45)
        assert.equal(view.items[1].layout,face(poses[(dir-i)&7]))
        if (i===2) {
          assert.equal(view.items[0].layout,hull+4*0x21)
          assert.deepEqual(view.vram.slice(at,at+160),new Uint8Array(rom.subarray(0x7bb44,0x7bbe4)))
        }
      }
    }
    for (const phase of [41,42]) {
      ram[0xb7e+player]=phase
      words[base+1]=face(phase)
      assert.equal(spriteView(memory,180).items[1].layout,face(phase))
    }
    assert.deepEqual(vram,before)
  }
})

test('ability poses preserve animation and leave unrelated OBJ graphics alone',()=>{
  // Native samples and expected poses after a quarter turn.
  for (const [phase,dir,from,top,bottom,to,expected] of [
    [9,1,0x5aeab,192,192,0x5b4ab,11], // Burning
    [13,0,0x80780,192,192,0x80780,14], // Tornado
    [13,0,0x80000,192,192,0x80000,13], // vortex
    [7,12,0x53480,160,160,0x51180,7], // airborne
    [7,12,0x7dec4,160,128,0x7e344,7], // Parasol
    [17,2,0x75391,160,160,0x75391,15], // Freeze
    [18,2,0x754d1,160,160,0x754d1,16],
    [4,1,0x6aa25,256,256,0x6ae25,4], // Needle
    [2,1,0x791b9,192,192,0x794b9,2], // Stone
  ]) {
    const ram=new Uint8Array(65536), words=new Uint16Array(ram.buffer)
    const vram=new Uint8Array(65536), memory={ram,rom,vram,registers:[0,3]}
    ram[0xb7e]=phase
    ram[0xd75e]=dir
    ram[0xd9da]=90
    ram[0x2884+0x180]=4
    words[0x2884/2]=word(rom,0x49295+2*phase)
    words[0x2886/2]=0xa165
    vram.set(rom.subarray(from,from+top),0xf800)
    vram.set(rom.subarray(from+top,from+top+bottom),0xfa00)
    const before=vram.slice(), rotated=vram.slice()
    rotated.set(rom.subarray(to,to+top),0xf800)
    rotated.set(rom.subarray(to+top,to+top+bottom),0xfa00)
    const view=spriteView(memory,90)
    assert.equal(view.items[0].layout,word(rom,0x49295+2*expected))
    assert.ok(Buffer.from(rotated).equals(view.vram),'Pose '+phase+' at '+from.toString(16))
    assert.deepEqual(vram,before)
    vram[0xfa00]^=1
    assert.equal(spriteView(memory,90).vram,vram)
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
          } else if((tile&65535)===0x374e) {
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

test('the landing pin follows both unguarded ramp lips when aiming around Extra 3-1',async()=>{
  const {game,memory}=await machine()
  for(let n=0;n<=3100;n++) {
    if(n===2660) {
      memory.ram[0x6a5a]=10
      memory.ram[0x6a5e]=0
    }
    game.step(introInput(n),0,true)
  }
  const field=courseFrame(memory),terrain=new Terrain(memory,field)
  for(let i=0;i<360;i++) {
    const view=spriteView(memory,0,memory.displayRam)
    const path=guide(view,field,terrain,true)
    const pin=view.items.find(item=>item.layout===0x8f57)
    if(pin) {
      const raw=guide(view,field,terrain).get(pin)
      const point=path.get(pin)
      const z=terrain.sample(...point)
      assert.ok(Math.abs(z-raw[2])<=2/16,'Landing height at '+word(view.ram,0xd9b4))
      if(i===14 || i===250) {
        // The predicted coordinates overshoot by more than two pixels,
        // but the game still places the pink marker on the upper ramp.
        assert.ok(terrain.sample(...raw)<7.5)
        assert.ok(z>9)
        assert.ok(Math.hypot(point[0]-raw[0],point[1]-raw[1])*32*Math.SQRT2>2)
      }
    }
    game.step(128,0,true)
    for(let n=0;n<15;n++) game.step(0,0,true)
  }
})

test('cliff shot keeps its landing pin on top and the rescue flight in screen axes',async()=>{
  const {game,memory}=await machine()
  let terrain
  for(let n=0;n<=4078;n++) {
    if(n===2660) {
      memory.ram[0x6a5a]=35>>3
      memory.ram[0x6a5e]=35&7
    }
    game.step(n<3100 ? introInput(n) : [3150,3260,3310,3380,3480].includes(n) ? 256 : 0,0,true)
    if(n!==3100 && n<3885) continue
    const f=courseFrame(memory), view=spriteView(memory,130,memory.displayRam)
    terrain??=new Terrain(memory,f)
    if(n===3100) {
      const pin=[...guide(view,f,terrain,true)].find(([o])=>o.layout===0x8f57)[1]
      assert.equal(terrain.sample(...pin),7)
      assert.ok(Math.hypot(pin[0]-2,pin[1]-12)<1/(32*Math.SQRT2))
      continue
    }
    const items=view.items.filter(o=>o.layout===0x16ed || (o.layout>=0xbd17 && o.layout<=0xbdd5))
    assert.equal(items.length,n<4010 ? 4 : 1)
    const wide={...view,items,gutter:71}
    const pieces=billboards(wide,f,terrain,true,[])
    for(let i=0;i<pieces.length;i+=8)
      assert.deepEqual([...pieces.slice(i,i+4)],[1.5,11.5,7,-5],'Return at '+n)
    if(n===3885) assert.ok(pieces[4]>199)
    if(n>=3940 && n<=3960) assert.deepEqual(pieces,billboards({...wide,gutter:0},f,terrain,true,[]))
  }
})

test('1P intro replaces just the board and the turn-end portrait survives the queue rebuild',async()=>{
  const {game,memory:m}=await machine()
  for(let n=0;n<=3521;n++) {
    game.step(n<3100 ? introInput(n) : n<3410 && n%26<2 ? 256 : 0,0,n!==2100)
    if(n===2100) {
      assert.ok(courseIntro(m))
      const colors=new Uint8Array(1024),art=new ArtAtlas()
      palette(m.cgram,colors,m.registers[0])
      art.intro(m.frame,new Uint32Array(colors.buffer))
      const frame=new Uint32Array(m.frame.buffer,m.frame.byteOffset,256*224)
      let changed=0
      for(let i=0;i<frame.length;i++) if(art.pixels[i]!==frame[i]) {
        assert.ok(i%256>=24 && i%256<232 && i>=23*256 && i<159*256)
        changed++
      }
      assert.ok(changed>20000)
    }
    if(n>=3517) {
      assert.ok(!courseIntro(m))
      assert.ok(spriteView(m,0,m.displayRam).items.some(item=>item.layout===0x9092))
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
    const dots=[], pins=[], path=guide(view,f,terrain,true)
    for(const [{layout},point] of path) {
      if(layout<0x8f57) dots.push(point.map(Math.fround))
      if(layout===0x8f57) pins.push(point.map(Math.fround))
    }
    const mesh=markerMesh(path,[],terrain,[0,1,.8,.6])
    assert.ok(mesh.length && mesh.every(Number.isFinite))
    for(let i=6;i<pieces.length;i+=8)
      assert.ok(![0x3663,0x3662,0x3661,0x3660,0x3064,0x329e,0x328e,
        0x300e,0x300d,0x700d,0x700c,0x300c].includes(pieces[i]))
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

test('the spinning star stays upright over its world anchor for a full turn',()=>{
  const anchor=[2.5,7.5,2]
  for(let i=0;i<128;i++) {
    const star={anchor,layout:0xd232,spin:i*Math.PI/64}
    const mesh=markerMesh([], [star],null,[0,1,.8,.6])
    // Ten shared outline points and two peaks, with no flat side band.
    const points=new Set()
    for(let j=0;j<mesh.length;j+=4) points.add(mesh.subarray(j,j+3).join())
    assert.equal(points.size,12)
    // In pose 1 the right arm is nearer the camera than the left.
    if(i===8) {
      const offsets=[...points].map(p=>{
        const [u,v]=p.split(',').map(Number)
        return [u-anchor[0]+v-anchor[1],u-anchor[0]-v+anchor[1]]
      }).sort((a,b)=>a[0]-b[0])
      assert.ok(offsets.at(-1)[1]>0 && offsets[0][1]<0)
    }
    const top=Math.max(...mesh.filter((_,j)=>j%4===2))
    for(const axis of [0,1]) {
      const tips=mesh.filter((_,j)=>j%4===axis && mesh[j-axis+2]===top)
      assert.ok(tips.every(value=>value===anchor[axis]))
    }
  }
})

test('Demo 9 advances HD guide beads and spinning stars on each emulated tick',async()=>{
  const {game,memory}=await machine()
  const pads=new Map([[320,8],[435,32],[465,32],[500,256],[620,32],[645,128],[670,128],[695,128],[730,256]])
  const positions=[], native=[], angles=[]
  let terrain
  for(let n=0;n<=2380;n++) {
    game.step(pads.get(n)||pads.get(n-1)||0,0,true)
    if(n<1810 || n>1829 && n<2137) continue
    const f=courseFrame(memory), view=spriteView(memory,0,memory.displayRam)
    terrain??=new Terrain(memory,f)
    if(n<1830) {
      for(const hd of [false,true]) {
        const path=guide(view,f,terrain,hd)
        const vs=[...path].filter(([o])=>o.layout===0x8f25).map(([,p])=>p[1])
        const v=Math.min(...vs)
        assert.ok(Number.isFinite(v))
        if(hd) positions.push(v)
        else native.push(v)
      }
    } else {
      const star=courseObjects(view,f,terrain).find(a=>a.spin!=null)
      assert.ok(star)
      angles.push(star.spin)
      const vertices=markerMesh([], [star],terrain,[0,1,.8,.6])
      assert.ok(vertices.length && vertices.every(Number.isFinite))
      assert.deepEqual(vertices,markerMesh([], [star],terrain,[1,0,1,0]))
    }
  }
  assert.equal(new Set(positions).size,20)
  assert.equal(new Set(native).size,4)
  for(let i=1;i<angles.length;i++) {
    const advance=(angles[i-1]-angles[i]+2*Math.PI)%(2*Math.PI)
    assert.ok(advance>0 && advance<=Math.PI/8+.00001)
  }
  assert.equal(new Set(angles.slice(0,16)).size,16)
  assert.equal(new Set(angles.slice(-64)).size,64)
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
      if(n===19) {
        const sprites=spriteView(memory,yaw)
        const items=sprites.items.filter(i=>i.bucket===0 && i.layout>=0x8ee9 && i.layout<0x8f25)
        assert.equal(items.length,4)
        for(const hd of [false,true]) {
          const arrows=gutter=>billboards({...sprites,items,gutter},f,terrain,hd,[])
          const native=arrows(0),wide=arrows(71)
          assert.equal(wide.length,12*8)
          for(let i=0;i<native.length;i+=8) {
            const offset=native[i]===24 ? -71 : native[i]===232 ? 71 : 0
            assert.equal(wide[i]+wide[i+4],native[i]+native[i+4]+offset)
            assert.equal(wide[i+1]+wide[i+5],native[i+1]+native[i+5])
          }
        }
      }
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

function checkCupOverlay(memory,f) {
  const oam=memory.oam.slice()
  let removed=0
  for(let i=0;i<512;i+=4) {
    if(oam[i+1]>=224 || (word(oam,i+2)&0x3000)) continue
    oam[i+1]=230
    removed++
  }
  assert.ok(removed)
  // Only visible art may override Accurate Lighting. Masking with
  // priority-zero sprites used to repaint over 1,000 terrain pixels.
  const visible=new Uint8Array(256*224), all=visible.slice()
  overlayMask(visible,{...memory,oam},f,true)
  overlayMask(all,memory,f,true)
  assert.ok(visible.includes(1))
  assert.ok(all.every((v,i)=>v===visible[i]))
}

test('the sloped cup uses its own surface and keeps native masks out of lit terrain',async()=>{
  const {game,memory}=await machine()
  const pad=new Map([[320,8],[435,32],[465,32],[500,256],[620,32],[645,32],[830,256]])
  const steps=[2682,2749,2756,2763,2770]
  for(let n=0;n<=2770;n++) {
    const check=steps.includes(n)
    game.step(pad.get(n)||pad.get(n-1)||0,0,!check)
    if(!check) continue
    const f=courseFrame(memory), t=new Terrain(memory,f)
    const v=spriteView(memory,120,memory.displayRam)
    const actors=courseObjects(v,f,t)
    assert.deepEqual(cupState(actors,v.vram).slice(0,4),[6.5,6.5,2.5,steps.indexOf(n)/4])
    if(n===2770) continue // The native transition mask has cleared.
    checkCupOverlay(memory,f)
    v.items=v.items.filter(o=>[0xd4d2,0xd58b,0xd59a].includes(o.layout))
    assert.ok(v.items.length>=2)
    const cup=actors.find(a=>a.layout===0xd58b)
    assert.equal(billboards(v,f,t,true,[cup]).length,0)
    // The opposite incline has its own mirrored set of OBJ masks.
    const mirror={...cup,layout:0xd540}
    assert.deepEqual(cupState([mirror],v.vram),cupState([cup],v.vram))
    v.items=[0xd540,0xd54f,0xd568,0xd4b4].map(layout=>({layout,x:0,y:0}))
    assert.equal(billboards(v,f,t,true,[mirror]).length,0)
  }
})

test('zoom can require a reveal even when the native camera stays put',async()=>{
  const {game,memory}=await machine()
  const pads=new Map([[320,8],[435,32],[465,32],[500,256],[620,32],[645,128],[670,128],[695,128],[730,256]])
  const close=Object.assign(new Camera(),{zoom:3,perspective:true})
  const wide=Object.assign(new Camera(),{perspective:true})
  let terrain
  for(let n=0;n<=2750;n++) {
    game.step(pads.get(n)||pads.get(n-1)||0,0,n<2660)
    if(n<2660) continue
    const f=courseFrame(memory), ram=memory.displayRam
    terrain??=new Terrain(memory,f)
    const a=close.transform(ram,f,terrain,true,398)
    const b=wide.transform(ram,f,terrain,true,398)
    if(n===2750) {
      assert.equal(f.cupTour.panned,false)
      assert.deepEqual(a.target,[5.5,7.5,2])
      assert.deepEqual(b.target,ball(ram))
    }
  }
})

test('UFO demo tours the distant cup at normal perspective scale, then returns',async()=>{
  const {game,memory}=await machine()
  const pad=new Map([[320,8],[435,32],[465,32],[500,256],[620,32],[645,32],[670,32],
    [695,128],[720,128],[745,128],[770,128],[830,256]])
  const camera=new Camera()
  camera.perspective=true
  const distant=Object.assign(new Camera(),{perspective:true,yaw:-45,pitch:65,zoom:.32})
  const phases=new Set()
  const shadows=new GroundShadows()
  let terrain,previous
  for(let n=0;n<=2765;n++) {
    game.step(pad.get(n)||pad.get(n-1)||0,0,n<2510)
    if (n===2160 || n===2165 || n===2166) {
      const rotated=spriteView(memory,90,memory.displayRam)
      assert.ok(rotated.items.some(o=>o.layout===0xa53c))
      assert.ok(rotated.items.some(o=>o.layout===(n===2166 ? 0x982d : 0x981d)))
    }
    if(n<2510) continue
    const f=courseFrame(memory)
    terrain??=new Terrain(memory,f)
    const v=spriteView(memory,0,memory.displayRam)
    const {target,screen}=camera.transform(v.ram,f,terrain,true)
    const overview=distant.transform(v.ram,f,terrain,true,398)
    if(previous) assert.ok(Math.hypot(...target.map((x,i)=>x-previous[i]))<1,'Pan at '+n)
    previous=target
    const actors=courseObjects(v,f,terrain)
    const cup=cupState(actors,v.vram)
    if(n>=2586 && n<=2609) {
      // The enemy loses its body layout at 2587 but the native OBJ
      // shadow stays on the floor until the first frame of the hole.
      shadows.update(v,f,terrain,actors,true)
      const native=v.items.some(o=>o.layout===0xecf6 && o.x===128 && o.y===110)
      assert.equal(native,n<2609,'Native shadow at '+n)
      assert.equal(shadows.cells[4*(7*f.width+11)+1],native ? 8 : 0,'HD shadow at '+n)
    }
    if(cup) phases.add(cup[3])
    if(n===2650 || n===2690) {
      checkCupOverlay(memory,f)
      assert.deepEqual(target,[11.5,7.5,2])
      assert.deepEqual(overview.target,ball(v.ram))
      assert.deepEqual(screen,[128,109])
      camera.yaw=180
      const reverse=camera.transform(v.ram,f,terrain,true)
      assert.deepEqual(reverse.target,target)
      assert.deepEqual(reverse.screen,[128,112])
      camera.yaw=0
    }
    if(n===2765) assert.deepEqual(target,ball(v.ram))
  }
  assert.deepEqual([...phases],[0,.25,.5,.75,1])
})

test('Gordos and their smooth shadows survive an empty native draw queue',async()=>{
  for(const id of [4,11]) {
    const {game,memory}=await machine()
    const marks=new GroundShadows(), positions=new Set(), radii=new Set()
    let terrain,last
    for(let n=0;n<3110;n++) {
      if(n===2660) {
        memory.ram[0x6a5a]=id>>3
        memory.ram[0x6a5e]=id&7
      }
      game.step(introInput(n),0,true)
      if(n<2900) continue
      const f=courseFrame(memory)
      terrain??=new Terrain(memory,f)
      const view=spriteView(memory,140,memory.displayRam)
      const actors=courseObjects(view,f,terrain)
      if(id===11 && n>=2906 && n<=2950) {
        const cloud=actors.find(a=>a.effects)
        const emitted=view.items.filter(o=>o.layout>=0xe92e && o.layout<=0xe9da)
        assert.deepEqual(cloud.effects.map(p=>p.layout),emitted.map(p=>p.layout))
        assert.equal(!!cloud.shadowLayout,view.items.some(o=>o.layout===0xe921))
        marks.update({...view,items:[]},f,terrain,[cloud])
        const opacity=marks.cells[4*2048+3] ? 1-marks.cells[4*64*33+3] : 0
        assert.ok(Math.abs(opacity-[1,.7,.4,.7][(n-2906)%4])<1e-6)
        const offscreen=billboards({...view,items:[]},f,terrain,true,[cloud])
        assert.ok(offscreen.some((z,i)=>i%8===2 && z===cloud.shadow[2]))
        assert.ok(offscreen.some((z,i)=>i%8===2 && z===cloud.anchor[2]))
      }
      const actor=actors.find(a=>a.type===(id===4?0x4c:0x4d))
      const [x,y,h]=actor.anchor
      positions.add([x,y].join())
      radii.add(actor.radius)
      assert.deepEqual(actor.shadow,[x,y,terrain.sample(x,y)])
      if(last) assert.ok(Math.abs(actor.radius-last)<.06,'Radius jump at '+n)
      last=actor.radius
      view.items=[]
      marks.update(view,f,terrain,[actor],true)
      assert.deepEqual([...marks.cells.slice(8192,8196)],[...actor.shadow,Math.fround(last)])
      const pieces=billboards(view,f,terrain,true,[actor])
      assert.ok(pieces.length)
      for(let i=0;i<pieces.length;i+=8)
        assert.deepEqual([...pieces.slice(i,i+3)],[x,y,Math.fround(h)])
    }
    if(id===4) assert.ok(positions.size>30)
    else {
      assert.equal(positions.size,1)
      assert.ok(radii.size>90 && radii.has(5) && radii.has(10))
    }
  }
})

test('losing a life keeps the fall and starburst in screen axes during orbit',async()=>{
  const {game,memory}=await machine()
  let terrain,high,low
  for(let n=0;n<=9296;n++) {
    // Repeated shots exhaust the last tomato on the second hole.
    game.step(n<3100 ? introInput(n) : n%26<2 ? 256 : 0,0,true)
    if(n<9176) continue
    const f=courseFrame(memory), view=spriteView(memory,n%360,memory.displayRam)
    terrain??=new Terrain(memory,f)
    const origin=ball(view.ram).map(Math.fround)
    const pieces=billboards(view,f,terrain,true)
    let count=0
    for(let i=0;i<pieces.length;i+=8) if(pieces[i+3]===-5) {
      assert.deepEqual([...pieces.slice(i,i+3)],origin)
      count++
    }
    assert.ok(count>0,'Missing burst on '+n)
    // The same pose appears at the apex and again below the player.
    if(n===9190 || n===9230) {
      const body=view.items.find(o=>o.layout===0xbf8b)
      const sprite=billboards({...view,items:[body]},f,terrain,true,[])
      assert.equal(sprite[3],-5)
      const pose={x:sprite[4],y:sprite[5],nativeY:body.y}
      if(n===9190) high=pose
      else low=pose
    }
  }
  assert.equal(low.x,high.x)
  assert.equal(low.y-high.y,low.nativeY-high.nativeY)
  assert.ok(low.y-high.y>100)
})

test('title demo 2 keeps the perspective pivot on the lip through the drop',async()=>{
  const {game,memory}=await machine()
  const camera=new Camera()
  camera.perspective=true
  let terrain, previousY
  for(let n=0;n<=8330;n++) {
    game.step(0,0,true)
    if(n<8320) continue
    const field=courseFrame(memory,true)
    terrain??=new Terrain(memory,field)
    const ram=memory.displayRam??memory.spriteRam??memory.ram
    const {target,screen}=camera.transform(ram,field,terrain,true)
    assert.ok(ball(ram)[2]<2)
    assert.equal(target[2],2)
    if(previousY!=null) assert.ok(Math.abs(screen[1]-previousY)<2,'Cup jump at '+n)
    previousY=screen[1]
  }
})

test('arrival and exit star pieces follow the tee and cup during orbit',async()=>{
  const {game,memory}=await machine()
  const camera=new Camera()
  camera.move(160,15)
  camera.perspective=true
  let terrain,previous
  for(let n=0;n<=4456;n++) {
    let pad=introInput(n)
    if([3110,3111,3150,3151].includes(n)) pad=1024
    if([3210,3211,3320,3321,3371,3372].includes(n)) pad=256
    game.step(pad,0,true)
    if(n<4440 && ![2782,2798,2827,4350,4395,4410].includes(n)) continue
    const f=courseFrame(memory,true)
    terrain??=new Terrain(memory,f)
    const view=spriteView(memory,160,memory.displayRam)
    const pieces=billboards(view,f,terrain,true)
    let high=0,low=Infinity
    for(let i=0;i<pieces.length;i+=8) if(pieces[i+3]===-1) {
      assert.deepEqual([...pieces.slice(i,i+2)],[n<3000 ? 6.5 : 8.5,3.5])
      high=Math.max(high,pieces[i+2])
      low=Math.min(low,pieces[i+2])
    }
    assert.ok(high>2)
    if(n>=4440) {
      // The same low star falls three pixels per tick while the scroll
      // accelerates past 16 pixels per tick, then comes to a stop.
      const {target}=camera.transform(view.ram,f,terrain,true)
      const offset=16*(target[2]-low)
      if(previous!=null) assert.ok(Math.abs(offset-previous-3)<.001,'Star trail jump at '+n)
      previous=offset
    }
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
