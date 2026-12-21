// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rom} from './harness.js'
import {detectLayout,validSize} from '../web/rom-layout.js'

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
