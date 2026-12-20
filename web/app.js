// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { boot } from './console.js'
import { Renderer } from './renderer.js'
import { setupControls } from './controls.js'
import { advance } from './launch.js'
import { paintSky } from './sky.js'
import { cartridge } from './storage.js'
import { setupRoom } from './room.js'

const $ = id => document.getElementById(id)
const canvas = $('game')
const saveKey = 'dream-course-us-sram'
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
const modal = () => $('help').open || $('room').open
const viewBlocked = () => loading || modal() || document.hidden
const blocked = () => paused || viewBlocked()

function size() {
  if (layout() && game) renderer.draw(game.memory)
}

function layout() {
  const viewWidth = renderer.viewWidth
  const fullscreen = !!document.fullscreenElement
  const compact = matchMedia('(max-width:680px),(max-height:630px)').matches
  const touch = $('touch').offsetHeight
  const reserve = fullscreen ? 0 : document.querySelector('header').offsetHeight +
    (compact ? 105 : 148) + (touch ? touch+20 : 0)
  const scale = Math.min((innerWidth-(fullscreen ? 0 : 36))/viewWidth,(innerHeight-reserve)/224)
  // A CSS pixel can span a fractional number of display pixels. Fit
  // whole SNES pixels on the display first, then convert back to CSS.
  // Use the same physical grid for the native canvas and the HD HUD.
  const multiple = Math.floor(scale * devicePixelRatio)
  const factor = multiple >= 1 ? multiple / devicePixelRatio : Math.max(.6,scale)
  // Fullscreen fits the actual monitor, including the fractional last
  // scale step. The 398-column raster approximates an exact 16:9 frame.
  const ratio = renderer.widescreen ? 16/9 : 256/224
  const width = fullscreen ? Math.min(innerWidth,innerHeight*ratio) : viewWidth*factor
  const height = fullscreen ? Math.min(innerHeight,innerWidth/ratio) : 224*factor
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

function readSave() {
  try {
    lastSaveData = localStorage.getItem(saveKey) || ''
    return Uint8Array.from(atob(lastSaveData),c => c.charCodeAt(0))
  } catch { return null }
}

function persist() {
  if (!game || loading || attract || room.busy) return
  const value = btoa(String.fromCharCode(...game.sram))
  if (value === lastSaveData) return
  try {
    localStorage.setItem(saveKey,value)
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
  $('pause').disabled = loading || (room.busy && !room.session?.owner)
  $('pause').querySelector('use').setAttribute('href',stopped ? '#play' : '#pauseIcon')
  $('pause').title = (stopped ? 'Resume' : 'Pause')+' ('+mapping.label('KeyP')+')'
  $('pause').ariaLabel = $('pause').title
  $('touch').inert = loading || stopped
}

let offline, inputRole, syncStart
const room = setupRoom({
  async makeGame() {
    const next=await boot(window.createSnes9xModule,rom)
    await advance(next)
    return next
  },
  enter(next) {
    offline ??= {game,paused}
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
      offline=null
      time=backlog=0
      draw()
    }
  },
  refresh() {
    const role=room.session?.seat+'-'+room.session?.mode+'-'+room.session?.paused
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

function draw() {
  cameraDirty = false
  if (game) renderer.draw(game.memory)
  canvas.classList.toggle('orbit',!!renderer.field && !loading)
}

async function launch() {
  loading = true
  updateControls()
  draw()
  notice('Loading game…')
  try {
    const next = await boot(window.createSnes9xModule,rom,readSave())
    await advance(next)
    game = next
    renderer.camera.reset()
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
  renderer.widescreen = enabled('widescreen')
  layout()
  if (!renderer.camera.perspective && !renderer.lighting && !renderer.upscale && !renderer.widescreen)
    renderer.camera.reset()
  draw()
}

function fullscreen() {
  if (document.fullscreenElement) document.exitFullscreen()
  else document.body.requestFullscreen({navigationUI:'hide'})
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
document.addEventListener('fullscreenchange',()=>{
  clearTimeout(hideTools)
  clearTimeout(hideCursor)
  document.body.classList.remove('show-tools','idle')
  if (document.fullscreenElement) {
    showTools()
    hideCursor = setTimeout(()=>document.body.classList.add('idle'),2200)
  }
  $('fullscreen').ariaLabel = document.fullscreenElement ? 'Exit Fullscreen' : 'Fullscreen'
  size()
})

function start(pad) {
  if (!attract || blocked() || room.busy) return
  sound()
  // Start during a demo returns to the title. Wait for a fresh press.
  leavingDemo = !!renderer.field
  attract = leavingDemo
  taps.clear()
  schedule(game.step(pad))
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
  draw()
  if (now-lastSave > 1500) {
    lastSave = now
    persist()
  }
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
for (const [key,id] of [['KeyC','perspective'],['KeyT','light'],['KeyV','hd'],['KeyD','widescreen']]) {
  commands[key] = $(id).onclick = () => {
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
  if (document.hidden) { persist(); audio?.suspend() }
  else if (!blocked() && audio) sound()
})
addEventListener('pagehide',persist)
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
    if (file.size!==0x100000 && file.size!==0x100200)
      throw new Error('Choose the original US release of Kirby’s Dream Course (.smc or .sfc).')
    rom = new Uint8Array(await file.arrayBuffer())
  } catch (error) {
    notice(error.message,true)
    return
  }
  if (!await launch()) return
  try {
    await cartridge('save',rom)
    savedRom()
  } catch {
    $('storage').textContent = 'Browser storage is unavailable. Choose the ROM again next time.'
  }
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
function savedRom() {
  $('forgetRom').disabled = false
  $('storage').textContent = 'Forgetting the ROM ends this session and keeps your battery save.'
}
$('forgetRom').onclick = async () => {
  persist()
  try {
    await cartridge('forget')
    location.reload()
  } catch {
    $('storage').textContent = 'Could not remove the ROM. Check your browser’s site storage settings.'
  }
}

try {
  updateSoundButton()
  renderer = new Renderer(canvas)
  applyViewOptions()
  watchPixelRatio()
  requestAnimationFrame(tick)
  rom = await cartridge('read').catch(() => null)
  if (!rom) notice(room.invited ? 'Choose Your ROM to Join Netplay' : 'Open Kirby’s Dream Course',true)
  else if (await launch()) savedRom()
} catch (error) {
  notice(error.message)
  console.error(error)
}
