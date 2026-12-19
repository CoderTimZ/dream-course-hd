import { boot } from './console.js'
import { Renderer } from './renderer.js'
import { advance } from './launch.js'
import { paintSky } from './sky.js'
import { cartridge } from './storage.js'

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
let renderer, game, rom, regular, audio
let loading = true, attract = true, paused = false, muted = false
const enabled = id => $(id).getAttribute('aria-pressed') === 'true'
let time = 0, backlog = 0, audioEnd = 0, lastSave = 0
let sessionMode = '', lastSaveData = '', resetHeld = false, leavingDemo = false
const quick = () => game && game !== regular
let cameraDirty = false
const viewBlocked = () => loading || $('help').open || document.hidden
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
  paintSky($('sky'))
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
  if (!regular || loading || attract || quick()) return
  const value = btoa(String.fromCharCode(...regular.sram))
  if (value === lastSaveData) return
  try {
    localStorage.setItem(saveKey,value)
    lastSaveData = value
  } catch {
    $('session').textContent = 'Browser storage is unavailable. This game will last until you close the tab.'
  }
}

function notice(text, retry = false) {
  $('notice').hidden = !text
  $('notice').querySelector('span').textContent = text
  $('picker').hidden = !retry
}

function update() {
  const mode = loading ? '' : paused ? 'resume' : attract ? 'start' : 'playing'
  const labelText = attract && renderer.field ? 'Title screen' : 'Start game'
  canvas.classList.toggle('orbit',!!renderer.field && !loading)
  if ($('startLabel').textContent!==labelText) $('startLabel').textContent = labelText
  if (mode !== sessionMode) {
    sessionMode = mode
    for (const id of ['start','resume']) $(id).hidden = mode !== id
    $('actions').hidden = mode !== 'start' && mode !== 'resume'
    $('pause').disabled = loading
    $('pause').querySelector('use').setAttribute('href',paused ? '#play' : '#pauseIcon')
    $('pause').title = paused ? 'Resume (P)' : 'Pause (P)'
    $('pause').ariaLabel = $('pause').title
    $('touch').hidden = attract || loading || paused
    size()
  }
}

function draw() {
  cameraDirty = false
  if (game) renderer.draw(game.memory)
  update()
}

async function launch(isQuick, save) {
  loading = true
  draw()
  notice(isQuick ? 'Heading to the first tee…' : 'Loading game…')
  try {
    const next = await boot(window.createSnes9xModule,rom,isQuick ? null : save ?? readSave())
    await advance(next,isQuick)
    game = next
    if (!isQuick) regular = game
    attract = !isQuick
    leavingDemo = false
    renderer.camera.reset()
    notice('')
    time = backlog = 0
    loading = false
    if (audio) sound()
    draw()
    return true
  } catch (error) {
    notice(error.message,true)
    return false
  }
}

function sound() {
  if (muted || !window.AudioContext) return
  if (!audio) {
    audio = new AudioContext({sampleRate:48000,latencyHint:'interactive'})
    updateSoundButton()
  }
  if (audio.state === 'suspended' && !blocked()) audio.resume()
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
  muted = !!audio && !muted
  if (muted) audio?.suspend()
  else sound()
  updateSoundButton()
}

function updateSoundButton() {
  const off=muted || !audio
  $('audio').querySelector('use').setAttribute('href',off ? '#muted' : '#sound')
  $('audio').title = off ? 'Enable sound (M)' : 'Mute (M)'
  $('audio').ariaLabel = $('audio').title
}

function togglePause() {
  if (loading || $('help').open) return
  paused = !paused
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
  audio?.suspend()
  $('returnTitle').hidden = !game || loading
  $('session').textContent = quick() ? 'Quick play uses a temporary save.' :
    'Regular game progress saves in this browser. Quick play starts a separate temporary game on the first tee.'
  // A modal restores whichever button was active when it opened. Return
  // keyboard input to the game, including the very first Enter press.
  document.activeElement?.blur()
  $('help').showModal()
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

function start(pad = 8) {
  if (!attract || blocked()) return
  sound()
  // Start during a demo returns to the title. Keep the launch buttons
  // and wait for a fresh press before handing control to the game.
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
    const layout = [0,2,8,9,12,13,14,15,1,3,4,5]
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

function tick(now) {
  requestAnimationFrame(tick)
  const dt = time ? Math.min((now-time)/1000,.1) : 0
  time = now
  if (viewBlocked()) return
  const pads = navigator.getGamepads?.() ?? []
  cameraKeys(dt,pads[0])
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
  if (code === 'ShiftLeft') code = 'ShiftRight'
  held.add(code)
  // Do not lose very brief presses between two animation frames.
  if (buttons[0].includes(code) || buttons[1].includes(code)) taps.add(code)
  if (attract && buttons[0].includes(code)) start(padMask(0))
}

function release(code) { held.delete(code === 'ShiftLeft' ? 'ShiftRight' : code) }
function resetView() { renderer.camera.reset(); draw() }
const commands = {KeyM:toggleSound,KeyF:fullscreen,KeyP:togglePause,KeyR:resetView,
  Numpad5:resetView,Slash:help}
for (const [key,id] of [['KeyC','perspective'],['KeyT','light'],['KeyV','hd'],['KeyD','widescreen']]) {
  commands[key] = $(id).onclick = () => {
    $(id).setAttribute('aria-pressed',String(!enabled(id)))
    applyViewOptions()
  }
}
addEventListener('keydown',e => {
  if (e.metaKey || e.ctrlKey || e.altKey || $('help').open || loading) return
  if (e.target.closest('button') && ['Enter','Space'].includes(e.code)) return
  if (commands[e.code] || cameraCodes.has(e.code) || buttons.flat().includes(e.code)) e.preventDefault()
  if (e.repeat) return
  if (commands[e.code]) return commands[e.code]()
  if (paused) {
    if (cameraCodes.has(e.code)) held.add(e.code)
  } else { sound(); press(e.code) }
})
addEventListener('keyup',e => release(e.code))
addEventListener('blur',() => { held.clear(); taps.clear(); pointers.clear() })
document.addEventListener('visibilitychange',() => {
  time = 0
  if (document.hidden) { persist(); audio?.suspend() }
  else if (!blocked() && audio) sound()
})
addEventListener('pagehide',persist)
addEventListener('resize',size)
document.addEventListener('fullscreenchange',size)
document.addEventListener('click',event => event.target.closest('button')?.blur())
for (const btn of document.querySelectorAll('[data-pad]')) {
  btn.onpointerdown = e => { btn.setPointerCapture(e.pointerId); sound(); press(btn.dataset.pad) }
  btn.onlostpointercapture = () => release(btn.dataset.pad)
}
canvas.oncontextmenu = e => e.preventDefault()
canvas.onclick = () => {
  if (!blocked()) sound()
}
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
$('startGame').onclick = () => start()
$('quick').onclick = () => { sound(); launch(true) }
$('resume').onclick = $('pause').onclick = togglePause
$('audio').onclick = toggleSound
$('controls').onclick = help
$('closeHelp').onclick = () => $('help').close()
$('help').onclose = () => {
  $('controls').blur()
  if (!blocked() && audio) sound()
}
$('returnTitle').onclick = () => {
  persist()
  const save=regular.sram.slice()
  paused = false
  held.clear()
  taps.clear()
  pointers.clear()
  $('help').close()
  sound()
  launch(false,save)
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
  if (!await launch(false)) return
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
  $('forgetRom').hidden = false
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
  if (!rom) notice('Open Kirby’s Dream Course',true)
  else if (await launch(false)) savedRom()
} catch (error) {
  notice(error.message)
  console.error(error)
}
