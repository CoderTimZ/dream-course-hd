// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { randomBytes } from 'node:crypto'
import { WebSocketServer, WebSocket } from 'ws'

const token = () => randomBytes(24).toString('base64url')
const send = (socket, data) => {
  if (socket?.readyState !== WebSocket.OPEN) return
  if (socket.bufferedAmount > 8 * 1024 * 1024) return socket.terminate()
  socket.send(JSON.stringify(data))
}
const reject = (socket, message, code) => {
  send(socket,{type:'error',message,code})
  socket.close(1008)
}
const mask = n => Number.isInteger(n) && n>=0 && n<=4095
const driver = room => room.seats[room.mode===2 ? 1 : 0]
const present = p => p?.socket && !p.away
function broadcast(room, data, except) {
  for (const p of room.people) if (p!==except) send(p.socket,data)
}

function roster(room) {
  // Keep the cartridge running even with an empty seat. A substitute
  // clock may advance neutral frames only. Never assign it the seat.
  const player=driver(room)
  const next=present(player) ? player : present(room.clock) ? room.clock :
    room.seats.find(present) ?? room.people.find(present)
  if (room.clock!==next && present(room.clock) && !room.paused) {
    // The returning player needs the last neutral frame before taking over.
    if (!room.edit) {
      room.edit={type:'return'}
      barrier(room)
    }
  } else room.clock=next
  broadcast(room,{type:'roster',host:room.host.id,paused:room.paused,mode:room.mode,clock:room.clock?.id ?? null,
    seats:room.seats.map(p=>p?.id ?? null),
    people:room.people.map(p=>({id:p.id,name:p.name,online:!!p.socket,away:p.away}))})
}

// Drain the current player's in-flight frames before a host edit. The
// driver acknowledges on the same ordered stream and stops until roster.
// A natural turn change also ends the current stream.
function barrier(room) {
  if (!room.edit) return
  clearTimeout(room.edit.timer)
  const active = room.clock
  if (active?.socket && !room.paused) {
    room.edit.serial = ++room.serial
    send(active.socket,{type:'drain',serial:room.serial})
    // A stalled tab must not prevent its host from replacing a player.
    room.edit.timer=setTimeout(()=>active.socket?.terminate(),10000)
  } else applyEdit(room)
}

function applyEdit(room) {
  const edit = room.edit
  clearTimeout(edit.timer)
  room.edit = null
  if (edit.type==='pause') room.paused = !room.paused
  else if (edit.type==='seat') {
    const target = room.people.find(p=>p.id===edit.id)
    if (target?.socket) {
      const old = room.seats.indexOf(target)
      if (old>=0) room.seats[old] = room.seats[edit.seat-1] ?? null
      if (edit.seat) room.seats[edit.seat-1] = target
    }
  }
  room.clock=null
  broadcast(room,{type:'resume'})
  roster(room)
}

function handle(room,p,msg) {
  if (msg.type==='away' && typeof msg.away==='boolean' && p.away!==msg.away) {
    p.away=msg.away
    if (p.away && room.edit && room.clock===p) applyEdit(room)
    else roster(room)
  } else if (msg.type==='menu' && room.mode===0 && room.seats[1]===p && mask(msg.pad) && !room.paused) {
    send(driver(room)?.socket,{type:'menu',pad:msg.pad})
  } else if (msg.type==='frames') {
    if (p!==room.clock || room.paused || msg.from!==room.count ||
        !Array.isArray(msg.inputs) || !msg.inputs.length || msg.inputs.length>8 ||
        ![0,1,2].includes(msg.mode) || !msg.inputs.every(n=>Number.isInteger(n) &&
          n>=0 && n<=0xffffff &&
          (p!==driver(room) ? n===0 : room.mode===0 || (room.mode===1 ? mask(n) : !(n&4095))))) {
      return reject(p.socket,'The room has moved ahead. Rejoin to sync.')
    }
    const end = room.count + msg.inputs.length
    if (end>room.log.length) {
      for (const member of room.people) if (member.socket) reject(member.socket,'The four-hour room limit was reached.')
      return
    }
    const change = msg.mode!==room.mode
    const check = change || end%300===0
    if ((end%300 && end%300<msg.inputs.length) ||
        (check && (!Number.isInteger(msg.hash) || (msg.hash>>>0)!==msg.hash)))
      return reject(p.socket,'Invalid sync checkpoint.')
    room.log.set(msg.inputs,room.count)
    if (check) room.hashes.set(end,msg.hash)
    broadcast(room,{type:'frames',from:room.count,inputs:msg.inputs,mode:msg.mode,
      hash:check ? msg.hash : undefined},p)
    room.count = end
    room.mode = msg.mode
    if (change) {
      room.clock=null
      if (room.edit) applyEdit(room)
      else roster(room)
    }
  } else if (msg.type==='drained' && p===room.clock && room.edit && room.edit.serial===msg.serial) {
    applyEdit(room)
  } else if (p===room.host && !room.edit && (msg.type==='pause' ||
      (msg.type==='seat' && [0,1,2].includes(msg.seat) && room.people.some(m=>m.id===msg.id && m.socket)))) {
    room.edit = {type:msg.type,seat:msg.seat,id:msg.id}
    barrier(room)
  }
}

export function attachRooms(server, allowedOrigin) {
  const rooms = new Map()
  // The creator's join message carries 8 KiB of base64-encoded battery RAM.
  const wss = new WebSocketServer({noServer:true,maxPayload:12*1024})
  server.on('upgrade',(req,socket,head)=>{
    if (req.url!=='/netplay' || !allowedOrigin(req) || wss.clients.size>=256) return socket.destroy()
    wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws))
  })
  const heartbeat = setInterval(()=>{
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate()
      else { ws.alive=false; ws.ping() }
    }
  },10000)
  heartbeat.unref()
  server.on('close',()=>{
    clearInterval(heartbeat)
    for (const ws of wss.clients) ws.terminate()
    wss.close()
  })

  wss.on('connection',socket=>{
    socket.alive = true
    socket.on('pong',()=>{socket.alive=true})
    socket.on('error',()=>socket.terminate())
    const timer = setTimeout(()=>socket.terminate(),10000)
    let room,p,credit=240,last=Date.now()
    function join(msg) {
      if (msg.type!=='join' || msg.version!==2 || typeof msg.digest!=='string' ||
          !/^[a-f0-9]{64}$/.test(msg.digest)) return reject(socket,'Refresh the page to update Netplay.')
      if (msg.room===null) {
        if (typeof msg.save!=='string' || msg.save.length!==10924 ||
            !/^[A-Za-z0-9+/]{10923}=$/.test(msg.save)) return reject(socket,'Invalid battery save.')
        if (rooms.size>=32) return reject(socket,'The server is full. Try again later.')
        room = {key:token(),digest:msg.digest,save:msg.save,people:[],seats:[null,null],mode:1,paused:false,serial:0,
          log:new Uint32Array(4*3600*61),count:0,hashes:new Map(),lastId:0}
        rooms.set(room.key,room)
      } else room = rooms.get(msg.room)
      if (!room) return reject(socket,'This room has expired or the invite link is invalid.')
      if (room.digest!==msg.digest) return reject(socket,
        'Use Unload ROM and choose the same ROM version as the room creator.','rom-mismatch')
      // A reload can reconnect before the old transport closes. Never
      // replace the returning player's credential with a spectator's.
      const returning=room.people.find(person=>person.secret===msg.secret)
      if (returning?.socket) return socket.close(4001,'Seat still connected')
      p = returning
      if (!p) {
        if (room.people.length>=12) return reject(socket,'This room is full.')
        const id=++room.lastId
        const name=typeof msg.name==='string' && msg.name.trim().slice(0,20)
        p = {id,secret:token(),name:name || 'Guest '+id}
        room.people.push(p)
        room.creator ??= id
        room.host ??= p
        const seat = room.seats.indexOf(null)
        if (seat>=0 && !msg.watch) room.seats[seat]=p
      }
      clearTimeout(timer)
      clearTimeout(p.expire)
      p.socket = socket
      p.away = false
      send(socket,{type:'welcome',room:room.key,id:p.id,secret:p.secret,mode:room.mode,count:room.count,
        save:room.save,creator:p.id===room.creator})
      // Only controller words and sparse checksums ever cross the wire.
      // Rebuild the emulator locally, never deserialize peer save states.
      for (let i=0;i<room.count;i+=4096) {
        socket.send(room.log.subarray(i,Math.min(room.count,i+4096)))
      }
      send(socket,{type:'checks',entries:Array.from(room.hashes)})
      roster(room)
    }
    function remove() {
      room.people = room.people.filter(member=>member!==p)
      room.seats = room.seats.map(member=>member===p ? null : member)
      if (!room.people.length) return rooms.delete(room.key)
      if (room.host===p) room.host=room.people.find(member=>member.socket) ?? room.people[0]
      roster(room)
    }
    function leave(grace) {
      clearTimeout(timer)
      if (!p || p.socket!==socket) return
      p.socket = null
      if (room.edit && room.clock===p) applyEdit(room)
      if (!grace) return remove()
      roster(room)
      p.expire = setTimeout(remove,30000)
      p.expire.unref()
    }
    socket.on('close',()=>leave(true))
    socket.on('message',(raw,binary)=>{
      if (socket.readyState!==WebSocket.OPEN) return
      const now=Date.now()
      credit=Math.min(240,credit+(now-last)*.12)-1
      last=now
      if (binary || credit<0) return socket.terminate()
      let msg
      try { msg=JSON.parse(raw) } catch { return socket.terminate() }
      if (!msg || typeof msg.type!=='string') return socket.terminate()
      if (!p) return join(msg)
      if (p.socket!==socket) return
      if (msg.type==='leave') { leave(false); socket.close() }
      else handle(room,p,msg)
    })
  })
}
