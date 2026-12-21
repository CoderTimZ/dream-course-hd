// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { RoomGame } from './netplay.js'
import { advance } from './launch.js'

// One private checkpoint in the creator's tab. Version it with the emulator
// build and compress asynchronously so a shot doesn't wait for storage.
const cacheKey='dream-course-netplay-snes9x-0.3.1-v1'
async function transform(bytes,stream) {
  const data=new Blob([bytes]).stream().pipeThrough(stream)
  return new Uint8Array(await new Response(data).arrayBuffer())
}
async function readCheckpoint(room) {
  if (!room) return
  try {
    const saved=JSON.parse(sessionStorage.getItem(cacheKey))
    if (saved?.room!==room || !Number.isSafeInteger(saved.frame) || saved.frame%300!==270) return
    const compressed=Uint8Array.from(atob(saved.data),c=>c.charCodeAt(0))
    return {frame:saved.frame,bytes:await transform(compressed,new DecompressionStream('gzip'))}
  } catch { /* Missing or damaged cache. Replay from the beginning. */ }
}

export function setupRoom({makeGame,enter,leave,refresh,play,persist}) {
  const $=id=>document.getElementById(id)
  const dialog=$('room')
  const available=location.protocol==='http:' || location.protocol==='https:'
  const roles=['Spectator','1P','2P']
  function invitation() {
    const id=new URLSearchParams(location.hash.slice(1)).get('room')
    return id && /^[a-zA-Z0-9_-]{32}$/.test(id) ? id : null
  }
  let key=invitation(), secret, socket, session, retry, attempts=0, busy=false
  const status=text=>{ $('roomStatus').textContent=text }
  function show() {
    if (dialog.open) return
    document.activeElement?.blur()
    dialog.showModal()
    dialog.scrollTop=0
    refresh()
  }
  function stored() {
    try { return sessionStorage.getItem('netplay:'+key) } catch { return null }
  }
  function address(id) {
    key=id
    const url=new URL(location.href)
    url.hash=id ? 'room='+id : ''
    history.replaceState(null,'',url)
    $('invite').value=url.href
  }
  function setup(message) {
    $('roomSetup').hidden=!available
    $('members').hidden=true
    $('leaveRoom').hidden=!key
    $('watchRoom').hidden=!key
    $('connectRoom').textContent=key ? 'Join Game' : 'Create Room'
    $('netplay').classList.remove('online')
    $('netplay').title=$('netplay').querySelector('span').textContent='Netplay'
    status(!available ? 'Open the hosted game to use Netplay.' :
      message || (key ? 'You’re invited to a private room.' :
        'Start from your battery save. Playing in your room replaces your local resume point.'))
  }

  function update() {
    const {people,seats,id,host,owner,seat,mode,active,waiting,paused,syncing}=session
    const role=roles[seat]
    const current=mode===0 ? 'Setup' : mode+'P'
    const state=syncing ? 'Syncing…' : paused ? 'Paused' : waiting ? (mode||1)+'P Away' :
      mode===0 ? 'Setup' : active ? 'Your Turn' : current+' Playing'
    $('netplay').classList.add('online')
    $('netplay').classList.toggle('playing',!!active && !paused && !waiting && !syncing)
    $('netplay').title=$('netplay').querySelector('span').textContent=role+' · '+state
    status(role+' · '+state+(owner ? ' · You can change seats below.' : ''))
    $('roster').replaceChildren(...people.map(person=>{
      const row=document.createElement('li')
      const name=document.createElement('bdi')
      name.textContent=[person.name,person.id===id && 'You',person.id===host && 'Host',
        !person.online ? 'Offline' : person.away && 'Away'].filter(Boolean).join(' · ')
      row.append(name)
      const position=seats.indexOf(person.id)+1
      if (owner && person.online) {
        const select=document.createElement('select')
        select.ariaLabel='Seat for '+person.name
        for (const label of roles) select.add(new Option(label))
        select.selectedIndex=position
        select.onchange=()=>{
          send({type:'seat',id:person.id,seat:select.selectedIndex})
          select.selectedIndex=position
        }
        row.append(select)
      } else row.append(roles[position])
      return row
    }))
    refresh()
  }
  function send(msg) {
    if (socket?.readyState===WebSocket.OPEN) socket.send(JSON.stringify(msg))
  }
  function end(message,retain=false,next=null) {
    if (busy) persist()
    clearTimeout(retry)
    send({type:'leave'})
    socket?.close()
    socket=session=null
    if (busy) leave()
    busy=false
    attempts=0
    if (!retain) {
      try { sessionStorage.removeItem(cacheKey) } catch {}
      try { sessionStorage.removeItem('netplay:'+key) } catch {}
      secret=null
      address(next)
    }
    setup(message)
    refresh()
    if (message) show()
    else dialog.close()
  }
  async function connect(watch=false) {
    if (!busy) persist()
    busy=true
    secret ??= stored()
    $('roomSetup').hidden=$('members').hidden=true
    $('leaveRoom').hidden=false
    status(attempts ? 'Reconnecting…' : 'Connecting…')
    refresh()
    const url=new URL('/netplay',location.href)
    url.protocol=location.protocol==='https:' ? 'wss:' : 'ws:'
    const ws=socket=new WebSocket(url)
    ws.binaryType='arraybuffer'
    ws.onclose=event=>{
      if (socket!==ws) return
      persist()
      session=null
      refresh()
      // The relay may still be waiting for the previous socket's heartbeat.
      if (key && secret && ++attempts<=(event.code===4001 ? 8 : 5)) {
        status('Reconnecting…')
        $('netplay').querySelector('span').textContent='Reconnecting…'
        retry=setTimeout(()=>connect(watch),attempts*700)
      } else if (event.code===4001) {
        secret=null
        try { sessionStorage.removeItem('netplay:'+key) } catch {}
        end('This seat is still active in another tab. Join again for a separate seat.',true)
      }
      else end('Could not reach the Netplay server. Check that the site hosts a room relay and try again.',!!key)
    }
    try {
      const [game,saved]=await Promise.all([makeGame(!key),readCheckpoint(key)])
      if (socket!==ws || ws.readyState>WebSocket.OPEN) return
      session=new RoomGame(game,send,play,update,{
        saved,
        async save(frame,bytes) {
          try {
            const compressed=await transform(bytes,new CompressionStream('gzip'))
            if (socket!==ws) return
            let raw=''
            for (let i=0;i<compressed.length;i+=8192)
              raw+=String.fromCharCode(...compressed.subarray(i,i+8192))
            sessionStorage.setItem(cacheKey,JSON.stringify({room:key,frame,data:btoa(raw)}))
          } catch { /* Storage is optional. Room play continues without it. */ }
        }
      })
      const join=()=>{
        if (socket===ws) send({type:'join',version:2,room:key,secret,watch,name:$('nickname').value,
          digest:game.digest,save:key ? undefined : btoa(String.fromCharCode(...game.sram))})
      }
      // Queue history and live inputs until every peer has booted from
      // the same initial battery save, including during reconnection.
      let pending=Promise.resolve()
      ws.onmessage=event=>{
        pending=pending.then(()=>receive(event)).catch(error=>{
          if (socket===ws) end(error.message,true)
        })
      }
      async function receive(event) {
        if (socket!==ws) return
        const msg=typeof event.data==='string' ? JSON.parse(event.data) : event.data
        if (msg.type==='error') return end(msg.message,msg.code==='rom-mismatch')
        if (msg.type==='welcome') {
          attempts=0
          address(msg.room)
          secret=msg.secret
          try { sessionStorage.setItem('netplay:'+key,secret) } catch {}
          game.sram.set(Uint8Array.from(atob(msg.save),c=>c.charCodeAt(0)))
          await advance(game,{toTitle:true})
          if (socket!==ws) return
          session.creator=msg.creator
          // Ownership can migrate. Only the original creator may restore
          // or record emulator snapshots, regardless of seat or role.
          if (!session.creator) session.cache=null
          // The local intro may still be initializing SRAM when a room is
          // created. Only changes after the shared title frame are progress.
          if (session.creator) session.savedBattery=game.sram.slice()
          $('inviteHint').textContent=['localhost','127.0.0.1'].includes(location.hostname)
            ? 'This local link works only on this computer.' : 'Anyone with this link can join. Share it privately.'
          $('members').hidden=false
          if (document.hidden) send({type:'away',away:true})
        }
        session.receive(msg)
        if (msg.type==='checks') enter(game)
      }
      if (ws.readyState===WebSocket.OPEN) join()
      else ws.onopen=join
    } catch (error) {
      if (socket===ws) end(error.message,true)
    }
  }

  $('netplay').onclick=show
  addEventListener('pagehide',()=>socket?.close())
  addEventListener('pageshow',event=>{
    if (event.persisted && busy && socket?.readyState===WebSocket.CLOSED) {
      clearTimeout(retry)
      connect()
    }
  })
  document.addEventListener('visibilitychange',()=>{
    if (session?.clock!==undefined && document.hidden) session.clock=null
    if (session?.id) send({type:'away',away:document.hidden})
  })
  $('closeRoom').onclick=()=>dialog.close()
  dialog.onclose=()=>{ $('netplay').blur(); refresh() }
  $('connectRoom').onclick=()=>connect()
  $('watchRoom').onclick=()=>connect(true)
  $('leaveRoom').onclick=()=>end()
  $('invite').onclick=()=> $('invite').select()
  $('copyLink').onclick=async ()=>{
    try {
      await navigator.clipboard.writeText($('invite').value)
      $('copyLink').textContent='Copied'
      setTimeout(()=>{ $('copyLink').textContent='Copy Link' },1600)
    } catch {
      $('invite').select()
      $('inviteHint').textContent='Copy the selected link to invite friends.'
    }
  }
  setup()
  return {
    get busy() { return busy },
    get session() { return session },
    get invited() { return !!key },
    invitationChanged() {
      const next=invitation()
      if (next===key || (!next && location.hash)) return false
      if (busy) end(null,false,next)
      else {
        secret=null
        key=next
        setup()
        if (!key) dialog.close()
      }
      return true
    },
    loaded() {
      if (key && available && stored()) connect()
      else if (key) show()
    },
    pause() { if (session?.owner) send({type:'pause'}) },
    tick(dt,pad) {
      try { return session?.tick(dt,pad) }
      catch (error) { end(error.message,true); return false }
    }
  }
}
