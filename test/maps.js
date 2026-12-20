// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
// Optional exhaustive loading check. The cartridge itself loads each map
// from an isolated pre-load snapshot. Never runs inside the game client.
import assert from 'node:assert/strict'
import { machine } from './harness.js'
import { introInput } from '../web/launch.js'
import { courseFrame } from '../web/console.js'
import { Terrain } from '../web/terrain.js'
import { buildRails } from '../web/rails.js'
import { Obstacles, waterCoverage } from '../web/obstacles.js'
import { billboards, courseObjects, GroundShadows, spriteView } from '../web/sprites.js'

const {game,memory,core} = await machine()
for (let n=0;n<2660;n++) game.step(introInput(n),0,true)
const size = core._s9xwasm_state_size()
const ptr = core._s9xwasm_state_save()
const state = core.HEAPU8.slice(ptr,ptr+size)
let count = 0, objects = 0
const shadows=new GroundShadows()
let flatBelt=false, rampBelt=false, sand=false, grass=false
for (let id=0;id<224;id++) {
  if (id>=180 && id<192) continue // unused slots and intro-only data
  core.HEAPU8.set(state,ptr)
  assert.ok(core._s9xwasm_state_load(ptr,size))
  memory.ram[0x6a5a] = id>>3
  memory.ram[0x6a5e] = id&7
  let field
  for (let i=0;i<145;i++) {
    game.step(0,0,i%5!==0)
    if (i%5===0 && (field=courseFrame(memory))) break
  }
  assert.equal(field?.id,id,'Loading map '+id)
  const t = new Terrain(memory,field)
  const art = new Obstacles(memory.ram,t)
  if (art.hasWater) {
    const cells=memory.ram.subarray(0x8390,0x8390+t.cells.length)
    assert.equal(waterCoverage(memory.vram),cells.includes(0x5d) ? 0 : 1,'Pool on map '+id)
  }
  const cut = art.openings.size ? t.buildMesh(art.openings) : null
  const moving=art.update(memory)
  // At the home camera, one height step projects to 16 screen pixels.
  // Every stripe, including at a transition to a ramp, is one pixel down.
  for (let i=0;i<art.vertices.length;i+=4) {
    const ink=art.vertices[i+3]&255
    if (ink===128 || ink===129) {
      const x=art.vertices[i], y=art.vertices[i+1]
      if (x%1===.5 && y%1===.5) {
        assert.equal(art.openings.has(Math.floor(y)*t.width+Math.floor(x)),ink===128)
        const drop=ink===128 ? 2/48 : 0
        assert.ok(Math.abs(t.sample(x,y)-art.vertices[i+2]-drop)<1e-5,'Bed depth on map '+id)
        if(ink===128) sand=true
        else grass=true
      }
      continue
    }
  }
  for (let i=0;i<moving?.length;i+=4) {
    const ink=moving[i+3]&255
    if (ink<65 || ink>68) continue
    const x=moving[i],y=moving[i+1],z=moving[i+2]
    // A belt can end exactly on a cliff. Use the triangle's interior
    // to identify its own cell, including for vertices on the far edge.
    const j=i-i%12
    const axis=k=>Math.floor((moving[k]+moving[k+4]+moving[k+8])/3)
    const u=axis(j),v=axis(j+1),cell=t.cell(u,v)
    const floor=cell.at(x-u,y-v)
    assert.ok(Math.abs(floor-z-1/16)<1e-5,'Belt depth on map '+id+' at '+[x,y])
    if (cell.heights.every(h=>h===floor)) flatBelt=true
    else rampBelt=true
  }
  for(let i=0;i<art.shadowSurfaces.length;i+=4) {
    const [x,y,z]=art.shadowSurfaces.subarray(i,i+3)
    // The fan center identifies the original cell even on a shared
    // edge with a different elevation on its far side.
    const j=i-i%12
    const u=Math.floor(art.shadowSurfaces[j]), v=Math.floor(art.shadowSurfaces[j+1])
    const floor=t.cell(u,v).at(x-u,y-v)
    assert.ok(Math.abs(floor-z)<1e-5,'Recess shadow plane on map '+id)
  }
  for (const mesh of [art.vertices,art.shadowSurfaces,moving,cut]) {
    if (!mesh) continue
    assert.ok(mesh.length%12===0 && mesh.every(Number.isFinite),'Obstacle mesh for map '+id)
    for (let i=0;i<mesh.length;i+=4) {
      const x=mesh[i],y=mesh[i+1],z=mesh[i+2]
      assert.ok(x>=0 && x<=t.width && y>=0 && y<=t.height && z>=0,'Obstacle placement for map '+id)
    }
  }
  const rails = buildRails(memory.ram,t)
  assert.ok(rails.length%12===0 && rails.every(Number.isFinite),'Rails for map '+id)
  if (id===0) {
    // All barriers on the first hole lie above the flat first level.
    let shadows=0, raised=0
    for (let i=0;i<rails.length;i+=4) {
      if (rails[i+3]===-2) {
        assert.equal(rails[i+2],1)
        shadows++
      } else {
        assert.ok(rails[i+2]>1 && rails[i+2]<1.2)
        raised++
      }
    }
    assert.ok(shadows && raised)
  }
  const sprites = billboards(memory,field,t)
  assert.ok(t.vertices.length>0 && t.vertices.every(Number.isFinite),'Geometry for map '+id)
  let underside=0
  for (let i=0;i<t.vertices.length;i+=4) if (t.vertices[i+3]===-1) {
    assert.equal(t.vertices[i+2],0)
    underside++
  }
  assert.equal(underside,t.cells.filter(Boolean).length*6,'Base coverage for map '+id)
  assert.ok(sprites.every(Number.isFinite),'Sprites for map '+id)
  // Move beyond the native view. Rebuild each live task on its own,
  // without any help from the console's screen-space draw queue.
  const view=spriteView(memory,145)
  view.items=[]
  const actors=courseObjects(view,field,t)
  shadows.update(view,field,t,actors,true)
  assert.ok(shadows.cells.every(Number.isFinite),'Shadow placement on map '+id)
  for(const actor of actors) {
    const pieces=billboards(view,field,t,true,[actor])
    assert.ok(pieces.every(Number.isFinite),'World placement on map '+id)
    if(actor.type===0x48 || actor.centered || actor.layout<0x2000) {
      assert.ok(pieces.length,'Missing actor '+actor.slot+' on map '+id)
      for(let j=0;j<pieces.length;j+=8) {
        const origin=actor.effects && pieces[j+2]===actor.shadow[2] ? actor.shadow : actor.anchor
        assert.deepEqual([...pieces.slice(j,j+3)],origin.map(Math.fround))
      }
      objects++
    }
  }
  count++
}
assert.ok(flatBelt && rampBelt,'Checked both flat and sloped conveyors')
assert.ok(sand && grass,'Checked recessed sand and flush chevron patches')
console.log(count+' ROM layouts built successfully, '+objects+' off-camera objects checked.')
