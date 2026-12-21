// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { boot, ROM_HASH, validSize, romError } from './console.js'
import { Renderer } from './renderer.js'
import { setupControls } from './controls.js'
import { advance } from './launch.js'
import { paintSky } from './sky.js'
import { cartridge, checkpoint, resume } from './storage.js'
import { setupRoom } from './room.js'

const $ = id => document.getElementById(id)
const canvas = $('game')
let saveKey, cachedRom=false
const buttons = [
  ['KeyZ','KeyA','ShiftRight','Enter','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','KeyX','KeyS','KeyQ','KeyW'],
  ['KeyB','KeyG','KeyY','Space','KeyI','KeyK','KeyJ','KeyL','KeyN','KeyH','KeyU','KeyO'],
]
const held = new Set()
const taps = new Set()
const pointers = new Map()
let renderer, game, rom, audio
let loading = true, attract = true, paused = false, muted = false, audioUnlocked = false
const enabled = id => $(id).getAttribute('aria-pressed') === 'true'
let time = 0, backlog = 0, audioEnd = 0, lastSave = 0
let lastSaveData = '', resetHeld = false, leavingDemo = false
let cameraDirty = false
let lastCheckpoint=0, progressDirty=false, pendingSave
const viewKey='dream-course-view-v1'
const options=['perspective','light','hd','xbrz','widescreen']
const axes=['yaw','pitch','zoom','panX','panY']
let lastView
const modal = () => $('help').open || $('room').open
const viewBlocked = () => loading || modal() || document.hidden
const blocked = () => paused || viewBlocked()

function size() {
  if (layout() && game) renderer.draw(game.memory)
}

function layout() {
  const viewWidth = renderer.viewWidth
  const fullscreen = document.body.classList.contains('immersive')
  const touch = matchMedia('(pointer:coarse)').matches
  const ratio = renderer.widescreen ? 16/9 : 256/224
  let width, height
  if (fullscreen || touch) {
    // Fill the available space, including fractional scale steps. In portrait
    // the toolbar and gamepad stay in flow, even in fullscreen.
    let w=innerWidth, h=innerHeight
    if (touch && (!fullscreen || matchMedia('(orientation:portrait)').matches)) {
      const main=document.querySelector('main')
      const pad=$('touch').offsetHeight
      w=main.clientWidth
      h=main.clientHeight-pad-main.querySelector('.strip').offsetHeight-
        (pad ? 2 : 1)*parseFloat(getComputedStyle(main).rowGap)
    }
    width=Math.min(w,Math.max(1,h)*ratio)
    height=width/ratio
  } else {
    // Keep the desktop frame on whole SNES pixels at fractional display scales.
    const compact=matchMedia('(max-width:680px),(max-height:630px)').matches
    const reserve=document.querySelector('header').offsetHeight+(compact ? 105 : 148)
    const scale=Math.min((innerWidth-36)/viewWidth,(innerHeight-reserve)/224)
    const multiple=Math.floor(scale*devicePixelRatio)
    const factor=multiple>=1 ? multiple/devicePixelRatio : Math.max(.6,scale)
    width=viewWidth*factor
    height=224*factor
  }
  document.documentElement.style.setProperty('--game-width',width)
  document.documentElement.style.setProperty('--game-height',height)
  alignCanvas()
  if (!fullscreen) paintSky($('sky'))
  return resizeDrawingBuffer()
}

function alignCanvas() {
  // Layout and compositing can round fractional positions separately.
  // Anchor the unscaled box at zero so only the final transform positions
  // the image, snapping it to the nearest physical pixel in the frame.
  const style = canvas.style
  style.left = style.top = '0'
  style.translate = 'none'
  const {x,y} = canvas.getBoundingClientRect()
  style.left = -x+'px'
  style.top = -y+'px'
  const snap = n => Math.round(n*devicePixelRatio)/devicePixelRatio
  style.translate = snap(x)+'px '+snap(y)+'px'
}

function resizeDrawingBuffer() {
  const hd = enabled('hd')
  const rect = canvas.getBoundingClientRect()
  const width = hd ? Math.round(rect.width * devicePixelRatio) : renderer.viewWidth
  const height = hd ? Math.round(rect.height * devicePixelRatio) : 224
  return renderer.resize(width,height,hd)
}

function watchPixelRatio() {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change',() => {
    watchPixelRatio()
    size()
  },{once:true})
}

function readSave(digest) {
  saveKey=digest===ROM_HASH ? 'dream-course-us-sram' : 'dream-course-sram-'+digest
  try {
    lastSaveData = localStorage.getItem(saveKey) || ''
    return Uint8Array.from(atob(lastSaveData),c => c.charCodeAt(0))
  } catch { return null }
}

function viewSettings() {
  return JSON.stringify(Object.fromEntries([
    ...options.map(id=>[id,enabled(id)]),
    ...axes.map(key=>[key,renderer.camera[key]])
  ]))
}

function saveView() {
  if (!renderer) return
  const view=viewSettings()
  if (view===lastView) return
  try { localStorage.setItem(viewKey,view); lastView=view } catch {}
}

function restoreView() {
  try {
    const saved=JSON.parse(localStorage.getItem(viewKey))
    for(const id of options) if(typeof saved?.[id]==='boolean')
      $(id).setAttribute('aria-pressed',String(saved[id]))
    if (axes.every(key=>Number.isFinite(saved?.[key])) && saved.zoom>=.32 && saved.zoom<=3 &&
        Math.abs(saved.pitch)<=84 && Math.abs(saved.yaw)<=180)
      for(const key of axes) renderer.camera[key]=saved[key]
  } catch {}
  applyViewOptions()
  lastView=viewSettings()
}

function canSave() {
  if (!game || loading) return false
  if (!room.busy) return !attract
  const session=room.session
  return session?.creator && !session.syncing && game===session.game && !!offline
}

function saveProgress() {
  saveView()
  if (!canSave()) return
  persist()
  if (room.busy) {
    const session=room.session
    if (session.savedFrame===session.frame) return pendingSave
    // Opening an empty room must not replace a local game with the title.
    if (!session.savedFrame && !session.log.subarray(0,session.frame).some(Boolean)) return
    session.savedFrame=session.frame
    // Keep playing the creator's last synchronized game on leaving.
    // Guests always return to their own suspended game.
    offline={game,paused:false,attract:false}
  } else {
    if (!progressDirty) return pendingSave
    progressDirty=false
  }
  lastCheckpoint=performance.now()
  pendingSave=checkpoint(game).catch(()=>{
    progressDirty=true
    $('storage').textContent='Could not save your current position. Check browser storage.'
  })
  return pendingSave
}

function autosave(now) {
  if (now-lastCheckpoint>=5000) {
    lastCheckpoint=now
    lastSave=now
    saveProgress()
  } else if (now-lastSave>1500) {
    lastSave=now
    persist()
  }
}

function persist() {
  if (!canSave()) return
  if (room.busy) {
    const session=room.session
    if (game.sram.every((b,i)=>b===session.savedBattery[i])) return
  }
  const value = btoa(String.fromCharCode(...game.sram))
  if (value === lastSaveData) return
  try {
    localStorage.setItem(saveKey,value)
    if (room.busy) {
      room.session.savedBattery.set(game.sram)
      offline.game.sram.set(game.sram)
    }
    lastSaveData = value
  } catch {
    $('storage').textContent = 'Browser storage is unavailable. This game will last until you close the tab.'
  }
}

function notice(text, retry = false) {
  $('notice').hidden = !text
  $('notice').querySelector('span').textContent = text
  $('picker').hidden = !retry
}

function updateControls() {
  const stopped = room.busy ? room.session?.paused : paused
  $('netplay').disabled = loading
  $('resetSystem').disabled = loading || room.busy
  $('pause').disabled = loading || (room.busy && !room.session?.owner)
  $('pause').querySelector('use').setAttribute('href',stopped ? '#play' : '#pauseIcon')
  $('pause').title = (stopped ? 'Resume' : 'Pause')+' ('+mapping.label('KeyP')+')'
  $('pause').ariaLabel = $('pause').title
  $('touch').inert = loading || stopped
}

let offline, inputRole, syncStart
const room = setupRoom({
  persist:saveProgress,
  makeGame(creating) {
    return boot(window.createSnes9xModule,rom,creating ? game.sram : undefined)
  },
  enter(next) {
    offline ??= {game,paused,attract}
    game=next
    paused=false
    time=backlog=0
    syncStart=room.session.frame
    notice(room.session.syncing ? 'Syncing game…' : '')
    draw()
  },
  leave() {
    notice('')
    if (offline) {
      game=offline.game
      paused=offline.paused
      attract=offline.attract
      offline=null
      time=backlog=0
      draw()
    }
  },
  refresh() {
    const role=room.session?.seat+'-'+room.session?.mode+'-'+room.session?.paused
    if (room.session?.paused && role!==inputRole) saveProgress()
    if (modal() || role!==inputRole) {
      held.clear()
      taps.clear()
    }
    inputRole=role
    updateControls()
    if (!blocked()) sound()
  },
  play:schedule
})

function promptForRom() {
  notice(room.invited ? 'Choose Your ROM to Join Netplay' : 'Open Kirby’s Dream Course',true)
}

// Following a #room link in this tab doesn't reload the player.
addEventListener('hashchange',()=>{
  if (!room.invitationChanged()) return
  if (!loading) room.loaded()
  else if (!rom && !$('picker').hidden) promptForRom()
})

function draw() {
  cameraDirty = false
  if (game) renderer.draw(game.memory)
  canvas.classList.toggle('orbit',!!renderer.field && !loading)
}

async function launch(reset=false) {
  loading = true
  updateControls()
  draw()
  notice('Loading game…')
  try {
    const next = await boot(window.createSnes9xModule,rom,readSave)
    const restored=await resume(next,reset).catch(()=>{
      $('storage').textContent='Automatic resume is unavailable. Check browser storage.'
      return false
    })
    if (!restored) await advance(next)
    game = next
    attract=!restored
    progressDirty=leavingDemo=paused=false
    lastCheckpoint=performance.now()
    notice('')
    time = backlog = 0
    loading = false
    updateControls()
    sound()
    draw()
    room.loaded()
    return true
  } catch (error) {
    notice(error.message,true)
    return false
  }
}

function sound() {
  if (muted || !window.AudioContext || blocked()) return
  if (!audio) {
    try {
      audio = new AudioContext({sampleRate:48000,latencyHint:'interactive'})
    } catch { return }
    audio.onstatechange = updateSoundButton
    updateSoundButton()
  }
  // Autoplay may stay suspended until a trusted user gesture.
  if (audio.state === 'suspended') audio.resume().catch(updateSoundButton)
}

function schedule(pcm) {
  if (!audio || muted || audio.state !== 'running' || !pcm.length) return
  const rate = audio.sampleRate
  const buffer = audio.createBuffer(2,pcm.length/2,rate)
  const left = buffer.getChannelData(0), right = buffer.getChannelData(1)
  for (let i=0; i<pcm.length; i+=2) {
    left[i/2] = pcm[i]/32768
    right[i/2] = pcm[i+1]/32768
  }
  const src = audio.createBufferSource()
  src.buffer = buffer
  src.connect(audio.destination)
  // Append on whole sample boundaries. Never rewind over queued sound.
  // After a stall, count catch-up frames toward the scheduling cushion.
  const now = Math.round(audio.currentTime * rate)
  if (!audioEnd || audioEnd < now) {
    const lead = Math.max(.006,.055 - Math.floor(backlog)/game.hz)
    audioEnd = now + Math.round(lead * rate)
  }
  src.start(audioEnd / rate)
  audioEnd += buffer.length
}

function toggleSound() {
  muted = audioUnlocked && !muted
  if (muted) audio?.suspend()
  else sound()
  updateSoundButton()
}

function updateSoundButton() {
  if (audio?.state==='running') audioUnlocked = true
  const off=muted || !audioUnlocked
  $('audio').querySelector('use').setAttribute('href',off ? '#muted' : '#sound')
  $('audio').title = (off ? 'Enable Sound' : 'Mute')+' ('+mapping.label('KeyM')+')'
  $('audio').ariaLabel = $('audio').title
}

function togglePause() {
  if (loading || modal()) return
  if (room.busy) return room.pause()
  paused = !paused
  updateControls()
  held.clear()
  taps.clear()
  if (paused) audio?.suspend()
  else sound()
  if (paused) saveProgress()
  draw()
}

function help() {
  held.clear()
  taps.clear()
  if ($('help').open) return $('help').close()
  if (!room.busy) audio?.suspend()
  // A modal restores whichever button was active when it opened. Return
  // keyboard input to the game, including the very first Enter press.
  document.activeElement?.blur()
  $('help').showModal()
  $('help').scrollTop = 0
}

// Use the button states for both the initial view and subsequent changes.
function applyViewOptions() {
  renderer.camera.perspective = enabled('perspective')
  renderer.lighting = enabled('light')
  renderer.artTexture.xbrz = enabled('xbrz')
  $('xbrz').disabled = !enabled('hd')
  renderer.widescreen = enabled('widescreen')
  layout()
  if (!renderer.camera.perspective && !renderer.lighting && !renderer.upscale && !renderer.widescreen)
    renderer.camera.reset()
  draw()
}

function fullscreen() {
  if (document.fullscreenElement) document.exitFullscreen()
  else if (document.body.classList.contains('immersive')) setFullscreen(false)
  else if (!document.fullscreenEnabled) setFullscreen(true)
  else document.body.requestFullscreen({navigationUI:'hide'}).catch(()=>setFullscreen(true))
}

// Fullscreen toolbars float over the framebuffer. Showing them never changes
// the size of the viewport or the camera's projection.
let hideTools, hideCursor
function showTools() {
  document.body.classList.add('show-tools')
  clearTimeout(hideTools)
  hideTools = setTimeout(()=>document.body.classList.remove('show-tools'),2200)
}
addEventListener('pointermove',e=>{
  if (!document.fullscreenElement || e.buttons || $('help').open) return
  document.body.classList.remove('idle')
  clearTimeout(hideCursor)
  hideCursor = setTimeout(()=>document.body.classList.add('idle'),2200)
  if (Math.min(e.clientX,e.clientY,innerWidth-e.clientX,innerHeight-e.clientY)<36 ||
      document.body.classList.contains('show-tools')) showTools()
})
addEventListener('pointerdown',e=>{
  if (document.fullscreenElement && e.pointerType==='touch') showTools()
})
addEventListener('keydown',e=>{
  if (document.fullscreenElement && e.key==='Tab' && !$('help').open) showTools()
})
document.addEventListener('fullscreenchange',()=>setFullscreen(!!document.fullscreenElement))
function setFullscreen(active) {
  document.body.classList.toggle('immersive',active)
  clearTimeout(hideTools)
  clearTimeout(hideCursor)
  document.body.classList.remove('show-tools','idle')
  if (active) {
    showTools()
    hideCursor = setTimeout(()=>document.body.classList.add('idle'),2200)
  }
  $('fullscreen').ariaLabel = active ? 'Exit Fullscreen' : 'Fullscreen'
  size()
}

function start(pad) {
  if (!attract || blocked() || room.busy) return
  sound()
  // Start during a demo returns to the title. Wait for a fresh press.
  leavingDemo = !!renderer.field
  attract = leavingDemo
  taps.clear()
  schedule(game.step(pad))
  progressDirty=true
  draw()
}

function padMask(player, pad) {
  let mask = 0
  buttons[player].forEach((code,i) => { if (held.has(code) || taps.has(code)) mask |= 1<<i })
  if (pad) {
    const layout = mapping.gamepad[player]
    layout.forEach((id,i) => { if (pad.buttons[id]?.pressed) mask |= 1<<i })
    if (pad.axes[0] < -.5) mask |= 64
    if (pad.axes[0] > .5) mask |= 128
    if (pad.axes[1] < -.5) mask |= 16
    if (pad.axes[1] > .5) mask |= 32
  }
  return mask
}

const cameraCodes = new Set(['Numpad6','Numpad4','Numpad8','Numpad2','Equal','Minus','NumpadAdd','NumpadSubtract'])
function cameraKeys(dt, pad) {
  if (!renderer.field) return
  const axis = i => Math.abs(pad?.axes[i]) > .18 ? pad.axes[i] : 0
  const direction = (a,b) => Number(held.has(a)) - Number(held.has(b))
  const turn = direction('Numpad6','Numpad4') + axis(2)
  const tilt = direction('Numpad8','Numpad2') - axis(3)
  const zoom = direction('Equal','Minus') + direction('NumpadAdd','NumpadSubtract')
  if (turn || tilt || zoom) renderer.camera.move(turn*dt*105,tilt*dt*55,2**(zoom*dt))
  const press = pad?.buttons[11]?.pressed
  if (press && !resetHeld) renderer.camera.reset()
  if (turn || tilt || zoom || (press && !resetHeld)) cameraDirty = true
  resetHeld = press
}

function gamepads() {
  return Array.from(navigator.getGamepads?.() ?? []).filter(Boolean)
}

function tick(now) {
  requestAnimationFrame(tick)
  const dt = time ? Math.min((now-time)/1000,.1) : 0
  time = now
  if (viewBlocked() && (!room.busy || loading || document.hidden)) return
  const pads = gamepads()
  if (!modal()) cameraKeys(dt,pads[0])
  if (room.busy) {
    const session=room.session
    // A replayed frame doesn't consume a tap made during a handoff.
    const count=session?.count
    const syncing=session?.syncing
    const changed=room.tick(dt,modal() ? 0 : padMask(0,pads[0]))
    if (!session?.active || session.count!==count || session.paused || session.syncing) taps.clear()
    // Never show a high-speed replay while catching up to the live game.
    if (session?.syncing && room.session===session) {
      const progress=(session.frame-syncStart)/(session.count-syncStart)
      notice('Syncing game… '+Math.floor(100*progress)+'%')
      return
    }
    if (syncing) notice('')
    autosave(now)
    if (changed || cameraDirty) draw()
    return
  }
  // Redraw the frozen frame without polling gameplay input or accruing
  // emulation time. Coalesce pointer events into one draw per refresh.
  if (paused) {
    if (cameraDirty) draw()
    return
  }
  let one = padMask(0,pads[0])
  const two = padMask(1,pads[1])
  if (leavingDemo) {
    if (!one) leavingDemo = false
    one = 0
  }
  // Let the cartridge run its own title animation and demo loop until
  // the first input. Do not synthesize Start just to unpause the title.
  if (attract && one) return start(one)
  backlog += dt * game.hz
  if (backlog < 1) return
  // Run the exact number of NTSC frames due, even on 120/144 Hz screens.
  while (backlog >= 1) {
    backlog--
    schedule(game.step(one,two,backlog>=1))
  }
  taps.clear()
  progressDirty=true
  draw()
  if (!attract) autosave(now)
}

function press(code) {
  held.add(code)
  // Do not lose very brief presses between two animation frames.
  if (buttons[0].includes(code) || buttons[1].includes(code)) taps.add(code)
  if (attract && buttons[0].includes(code)) start(padMask(0))
}

function release(code) { held.delete(code) }
function resetView() { renderer.camera.reset(); draw() }
const commands = {KeyM:toggleSound,KeyF:fullscreen,KeyP:togglePause,KeyR:resetView,
  Numpad5:resetView,Slash:help}
for (const [key,id] of [['KeyC','perspective'],['KeyT','light'],['KeyV','hd'],['KeyE','xbrz'],['KeyD','widescreen']]) {
  commands[key] = $(id).onclick = () => {
    if ($(id).disabled) return
    $(id).setAttribute('aria-pressed',String(!enabled(id)))
    applyViewOptions()
  }
}
const mapping = setupControls(buttons,gamepads,cameraCodes)
addEventListener('keydown',e => {
  if (e.metaKey || e.ctrlKey || e.altKey || modal() || loading) return
  if (e.target.closest('button') && ['Enter','Space'].includes(e.code)) return
  const code = mapping.key(e.code)
  if (commands[code] || cameraCodes.has(code) || buttons.flat().includes(code)) e.preventDefault()
  if (e.repeat || !code) return
  if (commands[code]) return commands[code]()
  if (paused) {
    if (cameraCodes.has(code)) held.add(code)
  } else { sound(); press(code) }
})
addEventListener('keyup',e => release(mapping.key(e.code)))
addEventListener('blur',() => { held.clear(); taps.clear(); pointers.clear() })
document.addEventListener('visibilitychange',() => {
  time = 0
  if (document.hidden) { saveProgress(); audio?.suspend() }
  else if (!blocked() && audio) sound()
})
addEventListener('pagehide',saveProgress)
addEventListener('resize',size)
document.addEventListener('click',event => {
  if (!audioUnlocked && !event.target.closest('#audio')) sound()
  if (!modal() && event.detail) event.target.closest('button')?.blur()
})
for (const btn of document.querySelectorAll('[data-pad]')) {
  btn.onpointerdown = e => { btn.setPointerCapture(e.pointerId); sound(); press(btn.dataset.pad) }
  btn.onlostpointercapture = () => release(btn.dataset.pad)
}
canvas.oncontextmenu = e => e.preventDefault()
canvas.onpointerdown = e => {
  if (viewBlocked() || !renderer.field) return
  canvas.setPointerCapture(e.pointerId)
  pointers.set(e.pointerId,e)
}
canvas.onlostpointercapture = e => pointers.delete(e.pointerId)
canvas.onpointermove = e => {
  const prev = pointers.get(e.pointerId)
  if (!prev || viewBlocked() || !renderer.field) return
  const cam = renderer.camera
  const {width,height} = canvas.getBoundingClientRect()
  const dx = (e.clientX-prev.clientX)*renderer.viewWidth/width
  const dy = (e.clientY-prev.clientY)*224/height
  if (pointers.size===2) {
    const other = Array.from(pointers.values()).find(p => p.pointerId !== e.pointerId)
    const distance = p => Math.max(1,Math.hypot(p.clientX-other.clientX,p.clientY-other.clientY))
    cam.move(0,0,distance(e)/distance(prev))
  } else if (e.buttons & 2) {
    cam.panX += dx
    cam.panY += dy
  } else cam.move(dx*1.15,dy*.65)
  pointers.set(e.pointerId,e)
  cameraDirty = true
}
canvas.onwheel = e => {
  if (viewBlocked() || !renderer.field) return
  e.preventDefault()
  renderer.camera.move(0,0,Math.exp(-Math.sign(e.deltaY)*.115))
  cameraDirty = true
}
$('pause').onclick = togglePause
$('audio').onclick = toggleSound
$('controls').onclick = help
$('closeHelp').onclick = () => $('help').close()
$('help').onclose = () => {
  updateControls()
  updateSoundButton()
  $('controls').blur()
  if (!blocked() && audio) sound()
}
$('fullscreen').onclick = fullscreen
$('home').onclick = resetView
$('openRom').onclick = () => $('rom').click()
$('rom').onchange = event => {
  const file = event.target.files[0]
  event.target.value = ''
  if (file) openRom(file)
}
async function openRom(file) {
  if ($('picker').hidden) return
  notice('Opening ROM…')
  try {
    if (!validSize(file.size)) throw new Error(romError)
    rom = new Uint8Array(await file.arrayBuffer())
  } catch (error) {
    notice(error.message,true)
    return
  }
  if (!await launch()) return
  try {
    await cartridge('save',rom)
    cachedRom=true
  } catch {
    $('storage').textContent = 'Browser storage is unavailable. Choose the ROM again next time.'
  }
  $('ejectRom').disabled = false
}
$('notice').ondragover = e => {
  e.preventDefault()
  if (!$('picker').hidden) $('notice').classList.add('drag')
}
$('notice').ondragleave = () => $('notice').classList.remove('drag')
$('notice').ondrop = e => {
  e.preventDefault()
  $('notice').classList.remove('drag')
  if (e.dataTransfer.files.length) openRom(e.dataTransfer.files[0])
}
$('resetSystem').onclick = async () => {
  if (loading || room.busy) return
  if (!window.confirm('Reset the system? You’ll return to the title screen and lose any unsaved progress.')) return
  persist()
  held.clear()
  taps.clear()
  pointers.clear()
  await launch(true)
}
$('ejectRom').onclick = async () => {
  if (!window.confirm('Eject the ROM? You’ll need to load it again to play. Your saved data will stay in this browser.')) return
  await saveProgress()
  try {
    if (cachedRom) await cartridge('forget')
    location.reload()
  } catch {
    alert('Could not eject the ROM. Check your browser’s site storage settings.')
  }
}

try {
  updateSoundButton()
  renderer = new Renderer(canvas)
  if (location.protocol!=='file:' && 'serviceWorker' in navigator && document.querySelector('link[rel=manifest]'))
    navigator.serviceWorker.register('sw.js').catch(error=>console.warn('Offline play unavailable',error))
  restoreView()
  watchPixelRatio()
  requestAnimationFrame(tick)
  rom = await cartridge('read').catch(() => null)
  if (!rom) promptForRom()
  else {
    cachedRom=true
    $('ejectRom').disabled = false
    await launch()
  }
} catch (error) {
  notice(error.message)
  console.error(error)
}
