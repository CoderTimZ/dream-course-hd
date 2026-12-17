// Longer replay audit. Drive the cartridge on every simulation tick, including
// frames a slow display could skip. Keep all test inputs out of the client.
import assert from 'node:assert/strict'
import { machine } from './harness.js'
import { courseFrame, signed, word } from '../web/console.js'
import { introInput } from '../web/launch.js'
import { Camera, Terrain } from '../web/terrain.js'
import { buildRails, railFlashes } from '../web/rails.js'
import { billboards, courseObjects, cupState, GroundShadows, spriteView } from '../web/sprites.js'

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

let frames=0
async function replay(name,limit,input,expected) {
  const {game,memory}=await machine()
  const shadows=new GroundShadows(), camera=new Camera()
  camera.perspective=true
  let terrain,lines,treeFrames=0,lastReturn
  const maps=[]
  const spins=new Map()
  for(let n=0;n<limit;n++) {
    const [one,two]=input(n,memory)
    game.step(one,two,true)
    const f=courseFrame(memory,true)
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
    camera.move(1,0)
    const view=spriteView(memory,camera.yaw,memory.displayRam)
    const actors=courseObjects(view,f,terrain)
    const cup=cupState(actors,view.vram)
    const {target,screen}=camera.transform(view.ram,f,terrain,true)
    assert.ok([...target,...screen].every(Number.isFinite),where)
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
    for(const actor of actors) {
      if(actor.spin!=null) {
        // Some hits reverse an already spinning star. Interpolation must
        // follow the task direction even between the eight native poses.
        const {slot,spin}=actor, last=spins.get(slot)
        const timer=word(view.ram,0x571c+slot)
        if(last?.frame===n-1 && timer!==last.timer) {
          const delta=Math.atan2(Math.sin(spin-last.spin),Math.cos(spin-last.spin))
          assert.equal(Math.sign(delta),signed(view.ram,0x581c+slot),where)
          assert.ok(Math.abs(delta)<=Math.PI/8+1e-6,where)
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
await replay('Two players and the day/night switch',6400,versus,[135])
for(let id=1;id<=20;id++) await replay('Demo '+id,10000,demoInput(id))
console.log(frames+' course frames checked.')
