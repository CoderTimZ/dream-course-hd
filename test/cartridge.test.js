// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {rom,machine} from './harness.js'
import {courseFrame} from '../web/console.js'
import {Terrain} from '../web/terrain.js'
import {billboards,courseObjects,GroundShadows,spriteView} from '../web/sprites.js'
import {detectLayout,validSize} from '../web/rom-layout.js'

test('Grump’s rescue stays anchored through release and landing', {skip:!process.env.GRUMP_ROM},async()=>{
  const {game,memory}=await machine(readFileSync(process.env.GRUMP_ROM))
  let terrain
  for(let n=0;n<=3700;n++) {
    const shot=(n%60<2 ? 256 : 0) | (n<2249 ? 64 : 0)
    game.step(n<2200 ? (n%130<3 ? (n<1200 ? 8 : 256) : 0) : shot,
      n<2200 ? (n%117===77 ? 256 : 0) : shot,true)
    if(n<3540) continue
    const field=courseFrame(memory), view=spriteView(memory,90,memory.displayRam)
    terrain??=new Terrain(memory,field)
    const items=view.items.filter(o=>o.layout===0x174b || (o.layout>=0xbd17 && o.layout<0xbea2))
    const parts=billboards({...view,items,gutter:71},field,terrain,true,[])
    assert.ok(parts.length,'Missing rescue at '+n)
    for(let i=0;i<parts.length;i+=8)
      assert.deepEqual([...parts.slice(i,i+4)],[5.5,4.5,5,-5],'Rescue at '+n)
  }
})

test('Grump’s waiting player remains visible across the second course warp', {skip:!process.env.GRUMP_ROM},async()=>{
  const {game,memory,core}=await machine(readFileSync(process.env.GRUMP_ROM))
  for(let n=0;n<=4530;n++) {
    // Select the second course in native WRAM before the map loads.
    if(n===1300) core.HEAPU8[0x14f814+0x6a5c]=1
    const shot=n>2500 && n%60<2 ? 256 : 0
    game.step(n<1300 ? (n%130<3 ? (n<1200 ? 8 : 256) : 0) : shot,
      n<1300 ? (n%117===77 ? 256 : 0) : shot,true)
    if(n<4000) continue
    const view=spriteView(memory,0,memory.displayRam)
    if(n===4400) {
      assert.equal(courseFrame(memory).id,8)
      assert.ok(view.ram[0x6a48] || view.ram[0x6a49])
    }
    assert.equal(view.items.filter(o=>o.layout===0x9533).length,1,'Pink at '+n)
  }
})

test('HD tables can move independently of the US cartridge layout',()=>{
  const base=rom.subarray(rom.length%0x8000)
  const moved=new Uint8Array(0x200000)
  moved.set(base)
  const ranges=[[0x40000,400],[0x9d81,224],[0x9569,248],[0x48d00,0x7000],[0x6dbac,15*288]]
  for(const [start,size] of ranges) {
    moved.copyWithin(start+0x100000,start,start+size)
    moved.fill(0,start,start+size)
  }
  const before=moved.slice()
  const view=detectLayout(moved).rom
  for(const [start,size] of ranges)
    assert.deepEqual(view.slice(start,start+size),new Uint8Array(base.subarray(start,start+size)))
  assert.deepEqual(moved,before)
  moved.fill(0,0x140000,0x140000+400)
  assert.throws(()=>detectLayout(moved),/compatible ROM/)
})

test('accept 8 KiB blocks with an optional copier header',()=>{
  for(const n of [0x100000,0x142000,0x200000,0x400000]) {
    assert.ok(validSize(n) && validSize(n+512))
    assert.ok(!validSize(n+1))
  }
  assert.ok(!validSize(0x80000) && !validSize(0x408000))
})

test('Grump’s first hole keeps all seven enemy bodies and shadows during orbit and native culling',
  {skip:!process.env.GRUMP_ROM},async()=>{
  const {game,memory}=await machine(readFileSync(process.env.GRUMP_ROM))
  const cells=[18,36,31,41,63,86,85]
  const shadows=new GroundShadows()
  for(let n=0;n<=2500;n++) {
    game.step(n%130<3 ? (n<1200 ? 8 : 256) : 0,n%117===77 ? 256 : 0,n<2200)
    if(n<2200 || n%10) continue
    const field=courseFrame(memory)
    const terrain=new Terrain(memory,field)
    const view=spriteView(memory,(n-2200)*1.2,memory.displayRam)
    // Even a fully culled draw queue must leave the live actors visible.
    if(n%20===0) view.items=[]
    const actors=courseObjects(view,field,terrain)
    assert.equal(actors.length,cells.length,'frame '+n)
    shadows.update(view,field,terrain,actors,true)
    const pieces=billboards(view,field,terrain,true,actors)
    for(const cell of cells) {
      const u=cell%field.width+.5, v=Math.floor(cell/field.width)+.5
      assert.equal(shadows.cells[cell*4+1],8)
      assert.equal(shadows.cells[cell*4],terrain.sample(u,v))
      assert.ok(pieces.some((x,i)=>i%8===0 && x===u && pieces[i+1]===v && pieces[i+3]!==1),
        'missing enemy on cell '+cell+' at frame '+n)
    }
  }
})
