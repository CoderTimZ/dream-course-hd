// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createScaler } from '../web/xbrz.js'

const module=new WebAssembly.Module(readFileSync(new URL('../web/xbrz.wasm',import.meta.url)))
const scale=createScaler(module)

function fixture() {
  const pixels=new Uint32Array(32*24)
  const colors=[0,0xff381165,0xffdd33f1,0xfff5f5f5,0xffaa2220,0x80a9d2ff,0xff1d231f]
  for(let y=0;y<24;y++) for(let x=0;x<32;x++)
    pixels[y*32+x]=colors[(Math.floor((x+2*y)/7)^Math.floor((x*x+y*y)/53))%colors.length]
  return pixels
}

test('xBRZ WASM matches native xBRZ 1.9 for opaque menus and transparent art',()=>{
  assert.deepEqual(WebAssembly.Module.imports(module),[])
  // Native 4x BGRA output, ignoring the unused high byte in RGB mode.
  const hashes=[
    '2433e11c718776753a7a317345bf9fb6e56b20164ae06d711561ed10db51b1eb',
    'b56514bbe05a02869447d19ad4a09b8fe225ddf2df457a25d5efa379423d1188'
  ]
  for (const alpha of [false,true]) {
    const result=scale(fixture(),32,32,24,alpha,4).slice()
    if (!alpha) for (let i=3;i<result.length;i+=4) result[i]=0
    assert.equal(createHash('sha256').update(result).digest('hex'),hashes[+alpha])
  }
})

test('xBRZ partial updates include neighboring rows at every HD scale',()=>{
  const pixels=fixture(), padded=new Uint32Array(48*24)
  for (let y=0;y<24;y++) padded.set(pixels.subarray(y*32,y*32+32),48*y)
  for (let factor=2;factor<=6;factor++) {
    const full=scale(pixels,32,32,24,true,factor).slice()
    const stride=32*factor*factor*4
    for (const [first,last] of [[0,5],[5,21],[21,24]]) {
      const slice=scale(padded,48,32,24,true,factor,first,last)
      assert.deepEqual(slice,full.subarray(first*stride,last*stride))
    }
  }
})
