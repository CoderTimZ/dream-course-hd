// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once, on } from 'node:events'
import WebSocket from 'ws'
import { serve } from '../server.js'

test('the hosted player offers licenses and matching client source without a ROM',async t=>{
  const server=await serve(0)
  t.after(()=>server.close())
  const get=path=>fetch('http://127.0.0.1:'+server.address().port+path)
  const notices=await (await get('/NOTICE.txt')).text()
  assert.match(notices,/GNU GENERAL PUBLIC LICENSE/)
  assert.match(notices,/Snes9x is freeware for PERSONAL USE only/)
  assert.match(notices,/SIL OPEN FONT LICENSE/i)
  const source=await (await get('/source.txt')).text()
  assert.match(source,/===== vendor\/xbrz\/bridge.cpp =====/)
  assert.match(source,/===== web\/renderer.js =====/)
  assert.doesNotMatch(source,/===== .*\.(smc|sfc|srm|state) =====/i)
  assert.equal((await get('/cartridge')).status,404)
})

test('rooms enforce origin, host and controller roles and reserve disconnected seats',{timeout:10000},async t=>{
  const server=await serve(0)
  const origin='http://127.0.0.1:'+server.address().port
  const url=origin.replace('http','ws')+'/netplay'
  const clients=[]
  t.after(()=>{
    for (const socket of clients) socket.terminate()
    server.close()
  })
  const crossSite=new WebSocket(url,{origin:'https://example.org'})
  await once(crossSite,'error')

  const save=Buffer.alloc(8192,42).toString('base64')
  async function connect(room=null,secret,digest='a'.repeat(64)) {
    const ws=new WebSocket(url,{origin})
    clients.push(ws)
    const events=on(ws,'message')
    const send=msg=>ws.send(JSON.stringify(msg))
    async function read(type) {
      for (;;) {
        const {value:[data,binary]}=await events.next()
        if (binary) continue
        const msg=JSON.parse(data)
        if (msg.type===type) return msg
      }
    }
    await once(ws,'open')
    send({type:'join',room,version:2,secret,digest,save:room ? undefined : save})
    return {read,send,ws}
  }
  const host=await connect()
  const welcome=await host.read('welcome')
  assert.equal(welcome.creator,true)
  const wrong=await connect(welcome.room,null,'b'.repeat(64))
  assert.match((await wrong.read('error')).message,/same ROM/)
  const guest=await connect(welcome.room)
  const second=await guest.read('welcome')
  assert.equal(second.save,save)
  assert.equal(second.creator,false)
  assert.notEqual(welcome.secret,second.secret)
  const overlap=await connect(welcome.room,second.secret)
  assert.equal((await once(overlap.ws,'close'))[0],4001)
  const watcher=await connect(welcome.room)
  const roster=await watcher.read('roster')
  assert.deepEqual(roster.seats,[1,2])
  assert.ok(!JSON.stringify(roster).includes(welcome.secret))
  watcher.send({type:'seat',id:3,seat:1})
  watcher.send({type:'frames',from:0,mode:1,inputs:[8]})
  assert.match((await watcher.read('error')).message,/sync/)
  host.send({type:'frames',from:0,mode:2,inputs:[8],hash:123})
  assert.deepEqual((await guest.read('frames')).inputs,[8])
  guest.ws.terminate()
  let away
  do { away=await host.read('roster') } while (!away.people.some(p=>p.id===2 && !p.online))
  assert.equal(away.clock,1)
  host.send({type:'frames',from:1,mode:2,inputs:[0,0]})
  // Order the returning connection after the neutral frames.
  host.ws.ping()
  await once(host.ws,'pong')
  const resumed=await connect(welcome.room,second.secret)
  const state=await resumed.read('welcome')
  assert.equal(state.id,2)
  assert.equal(state.count,3)
  assert.deepEqual((await resumed.read('checks')).entries,[[1,123]])
  const handoff=await host.read('drain')
  host.send({type:'frames',from:3,mode:2,inputs:[0]})
  host.send({type:'drained',serial:handoff.serial})
  assert.deepEqual((await resumed.read('frames')).inputs,[0])
  await resumed.read('resume')
  assert.equal((await resumed.read('roster')).clock,2)
  resumed.send({type:'frames',from:4,mode:2,inputs:[256<<12]})
  assert.deepEqual((await host.read('frames')).inputs,[256<<12])
  host.send({type:'seat',id:2,seat:1})
  const drain=await resumed.read('drain')
  resumed.send({type:'frames',from:5,mode:2,inputs:[0]})
  resumed.send({type:'drained',serial:drain.serial})
  assert.equal((await host.read('frames')).from,5)
  await host.read('resume')
  assert.deepEqual((await host.read('roster')).seats,[2,1])
  host.send({type:'frames',from:6,mode:2,inputs:[8]})
  assert.match((await host.read('error')).message,/sync/)
})
