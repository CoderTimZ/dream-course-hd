// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { machine } from './harness.js'
import { advance } from '../web/launch.js'
import { RoomGame } from '../web/netplay.js'

test('an empty 2P turn advances without borrowing input or accepting a stale handoff',()=>{
  const memory={ram:new Uint8Array(8192),registers:{7:0x51}}
  memory.ram[0x17ff]=1
  const inputs=[]
  const game={memory,hz:60,step(one,two) {
    inputs.push([one,two])
    memory.ram[0x1803]=2
  }}
  const sent=[]
  const peer=new RoomGame(game,msg=>sent.push(msg),()=>{},()=>{})
  const roster={type:'roster',host:1,seats:[1,null],people:[{id:1,online:true}],mode:1,clock:1}
  peer.receive({type:'welcome',id:1,mode:1,count:0})
  peer.receive({type:'checks',entries:[]})
  peer.receive(roster)
  peer.tick(.1,8)
  assert.equal(sent[0].mode,2)
  peer.receive(roster)
  assert.equal(peer.tick(.1,4095),false)
  peer.receive({...roster,mode:2})
  assert.equal(peer.active,false)
  assert.equal(peer.tick(.1,4095),true)
  assert.deepEqual(inputs,[[8,0],...Array(6).fill([0,0])])
  assert.deepEqual(sent[1].inputs,Array(6).fill(0))
})

test('the cartridge hands control between browsers with local input and deterministic catch-up',async ()=>{
  const peers=[]
  const roster={type:'roster',host:1,seats:[1,2],paused:false,
    people:[1,2,3].map(id=>({id,online:true}))}
  const history=[],entries=[]
  function relay(msg) {
    if (msg.type==='menu') return peers[0].receive(msg)
    assert.equal(msg.type,'frames')
    assert.equal(history.length,msg.from)
    history.push(...msg.inputs)
    if (msg.hash!==undefined) entries.push([history.length,msg.hash])
    for (const peer of peers) if (peer!==this) peer.receive(msg)
  }
  async function join(id,cache) {
    const {game}=await machine()
    await advance(game,{toTitle:true})
    const peer=new RoomGame(game,relay,()=>{},()=>{},cache)
    peer.receive({type:'welcome',id,count:history.length,mode:peers[0]?.mode ?? 1})
    peer.receive(new Uint32Array(history).buffer)
    peer.receive({type:'checks',entries})
    peer.receive(roster)
    peers.push(peer)
    return peer
  }
  let saved
  const cache={save(frame,bytes) {if (frame===1770) saved={frame,bytes}}}
  const a=await join(1,cache),b=await join(2,cache)
  const turns=[]
  for (let i=0;i<4100;i++) {
    const active=a.active ? a : b
    const other=a.active ? b : a
    const menu=i>=880 && i<1180 ? 32 : 256
    const pad=i<2 ? 8 : i===115 || i===116 ? 32 :
      i>=180 && i<1380 && (i+320)%100<2 ? menu : i>1700 && i%65<2 ? 256 : 0
    other.tick(1.000001/other.game.hz,i>=580 && i<1380 && (i+320)%100===21 ? menu : 0)
    while (active.frame<history.length) active.tick(1.000001/active.game.hz,0)
    active.tick(1.000001/active.game.hz,pad)
    assert.equal(active.frame,i+1)
    if (turns.at(-1)!==active.mode) turns.push(active.mode)
  }
  assert.deepEqual(turns.slice(0,5),[1,0,2,1,2])
  assert.ok(history.slice(1700).some(n=>n===256<<12))
  assert.ok(history.slice(1700).some(n=>n===256))
  const c=await join(3)
  while (c.syncing) c.tick(0,4095)
  const leading=a.frame===history.length ? a : b
  assert.deepEqual(c.game.memory.ram,leading.game.memory.ram)
  assert.deepEqual(c.game.memory.frame,leading.game.memory.frame)
  assert.equal(c.tick(1,4095),false)
  // Resume before both turn changes. A wrong snapshot must fall back
  // to ordinary replay without advancing from the wrong game state.
  const restored=await join(3,{...cache,saved})
  assert.equal(restored.frame,1800)
  while (restored.syncing) restored.tick(0,0)
  assert.deepEqual(restored.game.memory.ram,leading.game.memory.ram)
  assert.deepEqual(restored.game.memory.frame,leading.game.memory.frame)
  const wrong=await join(3,{...cache,saved:{...saved,frame:2070}})
  assert.equal(wrong.frame,0)
  while (wrong.frame<300) wrong.tick(0,0)
})
