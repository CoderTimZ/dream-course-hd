// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
// Longer replay audit. Drive the cartridge on every simulation tick, including
// frames a slow display could skip. Keep all test inputs out of the client.
import assert from 'node:assert/strict'
import { machine } from './harness.js'
import { courseFrame, signed, starTicks, word } from '../web/console.js'
import { introInput } from '../web/launch.js'
import { Camera, Terrain } from '../web/terrain.js'
import { buildRails, railFlashes } from '../web/rails.js'
import { markerMesh } from '../web/markers.js'
import { billboards, courseObjects, cupState, GroundShadows, overlayMask, spriteView } from '../web/sprites.js'

function demoInput(id) {
  const buttons=new Map([[320,8],[435,32],[465,32],[500,256],[830,256]])
  for(let i=0;i<Math.floor((id-1)/5);i++) buttons.set(620+i*25,32)
  for(let i=0;i<(id-1)%5;i++) buttons.set(695+i*25,128)
  return n=>[buttons.get(n)||buttons.get(n-1)||0]
}

function nextHole(n) {
  if([3110,3111,3150,3151].includes(n)) return [1024]
  if([3210,3211,3320,3321,3371,3372].includes(n) || (n>=4600 && n%100<2)) return [256]
  return [introInput(n)]
}

function lastHole(n,memory) {
  // Run the cartridge's course finale after the first hole-in-one.
  if(n===3500) {
    memory.ram[0x6a5e]=7
    memory.ram[0x6a60]=14
    memory.ram[0x6a62]=1
  }
  return nextHole(n)
}

function versus(n,memory) {
  if(n===1616) memory.ram[0x6a5e]=7 // Whispy Woods 8, before the map is loaded
  if(n===320 || n===321) return [8]
  if(n===435 || n===436) return [32]
  const menu=n>=1200 && n<1500 ? 32 : 256
  if(n>=500 && n<1700 && n%100<2) return [menu]
  if(n>=900 && n<1700 && n%100===21) return [0,menu]
  if([2120,2160,2200].includes(n)) return [0,2048]
  if([2280,2380,2412].includes(n)) return [0,256]
  return [n>3200 && n%137<2 ? 256 : 0,n>4300 && n%109<2 ? 256 : 0]
}

function versusSun(n,memory) {
  // Start the same switch activation in night mode to exercise the sun.
  if(n===2450) memory.ram[0x6a2e]=1
  return versus(n,memory)
}

function versusCup(n,memory) {
  // Leave two unclaimed enemies. The first capture then opens the cup.
  if(n===4300) for(let s=0;s<128;s+=2)
    if(word(memory.ram,0x4e1c+s)===0x49 && s!==10 && s!==4) memory.ram[0x539c+s]=0
  return versus(n,memory)
}

let frames=0
async function replay(name,limit,input,expected) {
  const {game,memory}=await machine()
  const shadows=new GroundShadows(), camera=new Camera()
  camera.perspective=true
  let terrain,lines,treeFrames=0,lastReturn,lastPivot
  const reverse=new Camera()
  reverse.perspective=true
  reverse.move(125,5,1.5)
  const maps=[]
  const spins=new Map()
  for(let n=0;n<limit;n++) {
    const [one,two]=input(n,memory)
    game.step(one,two,true)
    const f=courseFrame(memory,true)
    if(input===lastHole && n>=4390 && n<=4750) assert.ok(f?.starSky,name+' at '+n)
    if(input===lastHole && n===4500)
      assert.deepEqual(new Terrain(memory,f).vertices,terrain.vertices,'Enable 3D during departure')
    if(input===lastHole && n>=4791) assert.equal(f,null,name+' at '+n)
    if(!f) {
      terrain=null
      if(maps.length && !expected) break // end of a selected demo
      continue
    }
    if(!terrain || terrain.id!==f.id) {
      maps.push(f.id)
      terrain=new Terrain(memory,f)
      lines=[]
      buildRails(memory.ram,terrain,lines)
    }
    const where=name+' at '+n
    if(input===versus && n===5400) {
      // Both players have a star. Only the two 16x16 counters should
      // overlay the course, even when they occupy the same scanlines.
      const mask=new Uint8Array(256*224)
      overlayMask(mask,memory,f,false)
      for(let y=7;y<23;y++) {
        const line=mask.subarray(y*256,(y+1)*256)
        assert.ok(line.subarray(8,24).every(Boolean),where)
        assert.ok(line.subarray(232,248).every(Boolean),where)
        assert.ok(!line.subarray(24,232).some(Boolean),where)
      }
    }
    camera.move(1,0)
    const view=spriteView(memory,camera.yaw,memory.displayRam)
    const actors=courseObjects(view,f,terrain)
    const cup=cupState(actors,view.vram)
    const {target,screen}=camera.transform(view.ram,f,terrain,true)
    assert.ok([...target,...screen].every(Number.isFinite),where)
    if (input===versusCup && n>=3100 && n<=4890) {
      const pivot=reverse.transform(view.ram,f,terrain,true,398).target
      if (lastPivot && ((n>=3116 && n<=3152) || (n>=3856 && n<=3910) ||
          (n>=4644 && n<=4860))) {
        assert.ok(Math.hypot(...pivot.map((p,i)=>p-lastPivot[i]))<.3,'Camera jump '+where)
      }
      if (n===3865) assert.deepEqual(pivot,lastPivot,'Hold before the delayed player pan')
      if (n===4740) assert.deepEqual(pivot,[6.5,3.5,1],'Reach the revealed cup')
      lastPivot=pivot
    }
    if(name==='Title loop' && n>=6390 && n<=6404) {
      // The two scroll axes finish at different times. The original
      // camera and a reverse view must both reach the player smoothly.
      const home=new Camera()
      home.perspective=true
      const {screen}=home.transform(view.ram,f,terrain,true)
      home.yaw=180
      const {target}=home.transform(view.ram,f,terrain,true)
      if(lastReturn) {
        assert.ok(Math.hypot(...screen.map((v,i)=>v-lastReturn.screen[i]))<2.1,where)
        const step=Math.hypot(...target.map((v,i)=>v-lastReturn.target[i]))
        assert.ok(step>.01 && step<.07,where)
      }
      lastReturn={screen,target}
    }
    if(cup) assert.equal(cup[2],terrain.sample(...cup),where)
    shadows.update(view,f,terrain,actors,true)
    railFlashes(view,f,lines)
    const pieces=billboards(view,f,terrain,true,actors)
    assert.ok(pieces.length%8===0 && pieces.every(Number.isFinite),where)
    if(input===nextHole && n===3330) {
      const row=view.items.filter(o=>o.layout===0x928b || o.layout===0x9290)
      assert.equal(row.length,4)
      // Put the meter near either side so the row spans the HUD cutoff.
      for(const dx of [-72,72]) {
        const meter={...view,items:row.map(o=>({...o,x:o.x+dx}))}
        assert.deepEqual(billboards({...meter,gutter:71},f,terrain,true,[]),
                         billboards(meter,f,terrain,true,[]),where)
      }
    }
    if((input===versus && [4100,5400].includes(n)) || (input===nextHole && [3100,3180].includes(n))) {
      const hud=new Uint8Array(256*224)
      overlayMask(hud,memory,f,false)
      const wide=billboards({...view,hud,gutter:71},f,terrain,true)
      const panel=n===3100 || n===4100
      const portraits=new Set()
      for(let i=0;i<wide.length;i+=8) {
        if(wide[i+3]!==1 || wide[i+1]<180 || Math.abs(wide[i]-128)<80) continue
        const side=Math.sign(wide[i]-128)
        portraits.add(side)
        assert.equal(wide[i+4]-pieces[i+4],panel ? 0 : side*71,where)
      }
      assert.equal(portraits.size,input===versus ? 2 : 1,where)
    }
    if(input===versus && [7130,7500].includes(n)) {
      const i=n===7130 ? 0 : 2
      const x=signed(view.ram,0x91e+i)-signed(view.ram,0x86)
      assert.ok(x< -24 || x>=296,where)
      assert.ok(spriteView(memory,0,view.ram).items.some(o=>o.x===x && o.layout===(i ? 0x9963 : 0x9563)),where)
      assert.ok(shadows.players[i ? 3 : 0]>=0,where)
      // Replay the same cull with the stationary Stone pose from Demo 11.
      const ram=view.ram.slice()
      ram[0xb7e+i]=2
      const stone=spriteView(memory,135,ram)
      assert.ok(stone.items.some(o=>o.x===x && o.layout===(i ? 0x9993 : 0x9593)),where)
      ram.fill(255,0xb7e+i,0xb80+i)
      assert.ok(!spriteView(memory,135,ram).items.some(o=>o.x===x && o.layout===(i ? 0x9993 : 0x9593)),where)
    }
    if(input===versusCup && n>=4774 && n<=5450) {
      const pair=actors.find(a=>a.twins)
      assert.ok(pair,where)
      const mesh=markerMesh([], [pair],terrain,[1,0,1,0])
      assert.equal(mesh.length,2*20*3*4,where)
      assert.ok(mesh.every(Number.isFinite),where)
      if(n>=4826 && n<=4890) {
        const previous=spins.get('pair')
        if(previous!=null) {
          const delta=(pair.twins.angle-previous+Math.PI)%Math.PI
          assert.ok(Math.abs(delta-Math.PI/64)<1e-6,where)
        }
        spins.set('pair',pair.twins.angle)
      }
    }
    if(input===versusCup && n>=6885 && n<=6915) {
      const pair=actors.find(a=>a.twins?.falling)
      assert.ok(pair,where)
      const {dy,layout,ink}=pair.twins
      assert.equal(ink,157,where)
      const queued=view.items.filter(o=>o.layout===layout && Math.abs(o.x+f.sx-pair.x)<=4)
      assert.equal(queued.length,2,where)
      assert.ok(queued.every(o=>Math.abs(o.y+signed(view.ram,0x88)-pair.y-dy)<=1),where)
      const mesh=markerMesh([], [pair],terrain,[1,0,1,0])
      assert.equal(mesh.length,2*20*3*4,where)
      if(n===6894) assert.equal(dy,-11,where)
      if(n===6915) assert.ok(dy>24,where)
    }
    if(input===versus || input===versusSun) {
      const effects=view.items.filter(o=>o.layout>=0xd7f2 && o.layout<=0xe120)
      if(input===versusSun && n===2573) assert.deepEqual(effects.map(o=>o.layout),[0xd9e6,0xdb62],where)
      if(input===versus && n===2580) assert.deepEqual(effects.map(o=>o.layout),[0xdd51,0xdfd1],where)
      // Each layer must use its native screen anchor, even during an orbit.
      for(const item of effects) {
        const layer=billboards({...view,items:[item]},f,terrain,true,[])
        assert.ok(layer.length,where)
        for(let i=0;i<layer.length;i+=8)
          assert.deepEqual([...layer.slice(i,i+4)],[item.x,item.y,0,1],where)
      }
    }
    for(const actor of actors) {
      if(actor.spin!=null) {
        // Some hits reverse an already spinning star. Interpolation must
        // follow the task direction even between the eight native poses.
        const {slot,spin}=actor, last=spins.get(slot)
        const target=view.stars.get(slot).target
        assert.equal(Math.round(target)&7,word(view.ram,0x5d9c+slot),where)
        const timer=word(view.ram,0x571c+slot)
        if(last?.frame===n-1 && timer!==last.timer) {
          const delta=Math.atan2(Math.sin(spin-last.spin),Math.cos(spin-last.spin))
          assert.equal(Math.sign(delta),signed(view.ram,0x581c+slot),where)
          assert.ok(Math.abs(delta)<=Math.PI/8+1e-6,where)
          const ticks=starTicks[word(view.ram,0x569c+slot)]??8
          assert.ok(Math.abs(Math.abs(delta)-Math.PI/(8*ticks))<1e-6,where)
        }
        spins.set(slot,{frame:n,spin,timer})
      }
      if(actor.centered) assert.ok(actor.seen,where)
      if(actor.type===0x48 && actor.layout) {
        treeFrames++
        assert.equal(actor.shadow,undefined,where)
        assert.ok(pieces.some((x,j)=>j%8===0 && x===actor.anchor[0] &&
          pieces[j+1]===actor.anchor[1] && pieces[j+2]===Math.fround(actor.anchor[2])),where)
      }
    }
    frames++
  }
  if(expected) assert.deepEqual(maps,expected,name)
  else assert.equal(maps.length,1,name)
  if(name==='Title loop') assert.equal(treeFrames,44)
  console.log(name+' checked on '+maps.join(', '))
}

await replay('Title loop',16535,()=>[0],[0,42,44,77])
await replay('Hole in one, scorecard and next tee',6400,nextHole,[0,1])
await replay('Last hole star flight',4805,lastHole,[0])
await replay('Two players and the day/night switch',8300,versus,[135])
await replay('Two players and the sun animation',2800,versusSun,[135])
await replay('Two-player cup stars',6922,versusCup,[135])
for(let id=1;id<=20;id++) await replay('Demo '+id,10000,demoInput(id))
console.log(frames+' course frames checked.')
