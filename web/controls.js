// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
const storageKey = 'dream-course-controls-v1'
// Order within each player follows the SNES input mask, low bit first.
const actions = ['B · Back / Ability','Y','Select','Start','Up','Down','Left','Right','A · Confirm / Shoot','X','L','R']
const padButtons = [0,2,8,9,12,13,14,15,1,3,4,5]
const faceButtons = ['A / Cross','B / Circle','X / Square','Y / Triangle']
const padNames = [...faceButtons,'LB / L1','RB / R1','LT / L2','RT / R2',
  'Select','Start','L3','R3','Up Arrow','Down Arrow','Left Arrow','Right Arrow','Home']
const shortcuts = {
  KeyC:['perspective','Perspective'], KeyT:['light','Accurate Lighting'],
  KeyV:['hd','HD'], KeyD:['widescreen','Widescreen'], KeyR:['home','Reset Camera'],
  KeyM:['audio','Sound'], KeyP:['pause','Pause'], KeyF:['fullscreen','Fullscreen'],
  KeyE:['xbrz','xBRZ']
}
const names = {ArrowUp:'Up Arrow',ArrowDown:'Down Arrow',ArrowLeft:'Left Arrow',ArrowRight:'Right Arrow',ShiftRight:'Shift',
  Semicolon:';',Quote:"'",Backquote:'`',BracketLeft:'[',BracketRight:']',Comma:',',Period:'.',Backslash:'\\'}
const keyName = code => names[code] ?? code.replace(/^(Key|Digit)/,'').replace('Numpad','Num ')

function showBinding(element,name) {
  if (faceButtons.includes(name)) {
    const [letter,shape] = name.split(' / ')
    element.innerHTML = letter+' /<svg class="faceButton" aria-hidden="true"><use href="#ps'+shape+'"/></svg>'
    return
  }
  const direction = ['Up Arrow','Right Arrow','Down Arrow','Left Arrow'].indexOf(name)
  if (direction<0) {
    element.textContent = name
    return
  }
  element.innerHTML = '<svg aria-hidden="true"><use href="#directionArrow"/></svg>'
  element.firstChild.style.transform = 'rotate('+direction*90+'deg)'
}

export function setupControls(buttons,gamepads,cameraCodes) {
  const $ = id => document.getElementById(id)
  const help = $('help'), status = $('bindingStatus')
  const defaults = {keyboard:[...buttons,Object.keys(shortcuts)],gamepad:[padButtons,padButtons.slice()]}
  const reserved = new Set([...cameraCodes,'Numpad5','Slash','Tab','Escape','ShiftLeft','Unidentified'])
  const validKey = key => typeof key==='string' && /^[A-Za-z0-9]+$/.test(key) &&
    !reserved.has(key) && !/^(Meta|Alt|Control|F\d)/.test(key)
  const validButton = n => Number.isInteger(n) && n>=0 && n<64 && n!==11
  const unique = a => new Set(a).size===a.length
  const bindings = structuredClone(defaults)
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey))
    for (const type of Object.keys(defaults)) {
      const rows = saved?.[type]
      // Extend pre-xBRZ bindings without overwriting a remapped E key.
      if (type==='keyboard' && Array.isArray(rows) && Array.isArray(rows[2]) && rows[2].length===defaults.keyboard[2].length-1)
        rows[2].push(['KeyE',...defaults.keyboard.flat()].find(key=>!rows.flat().includes(key)))
      if (Array.isArray(rows) && rows.length===defaults[type].length &&
          rows.every((r,i)=>Array.isArray(r) && r.length===defaults[type][i].length &&
            unique(r) && r.every(type==='keyboard' ? validKey : validButton)) &&
          (type==='gamepad' || unique(rows.flat()))) bindings[type] = rows
    }
  } catch { /* The controls also work without persistent browser storage. */ }

  // Translate physical keys into the existing logical inputs. Touch and
  // camera buttons continue to send their own actions regardless of remaps.
  const keys = new Map()
  const label = code => keyName(bindings.keyboard[2][defaults.keyboard[2].indexOf(code)])
  const titles = Object.values(shortcuts).map(([id])=>$(id).title)
  function apply() {
    keys.clear()
    bindings.keyboard.forEach((row,p)=>row.forEach((key,i)=>keys.set(key,defaults.keyboard[p][i])))
    defaults.keyboard[2].forEach((code,i)=>{
      $(shortcuts[code][0]).title = titles[i].replace('('+keyName(code)+')','('+label(code)+')')
    })
    showBinding($('home').querySelector('kbd'),label('KeyR'))
    $('game').ariaLabel = 'Kirby’s Dream Course. Press '+keyName(bindings.keyboard[0][3])+' to start.'
  }

  let type = 'keyboard', target, frame
  const hint = () => type==='keyboard' ? 'Select a key, then press its replacement. Assigned keys swap places.' :
    'Standard gamepads work automatically. Select a button to change it, then press the new button on that player’s pad.'
  const display = value => type==='keyboard' ? keyName(value) : padNames[value] ?? 'Button '+(value+1)
  function cancel() {
    cancelAnimationFrame(frame)
    if (target) {
      target.button.removeAttribute('aria-pressed')
      showBinding(target.button,display(bindings[type][target.player][target.index]))
      target = null
    }
    status.textContent = hint()
  }
  function save(message) {
    apply()
    render()
    try {
      localStorage.setItem(storageKey,JSON.stringify(bindings))
      status.textContent = message
    } catch {
      status.textContent = 'Controls changed for this tab. Browser storage is unavailable.'
    }
  }
  function assign(value) {
    const {player,index} = target
    const rows = bindings[type], old = rows[player][index]
    if (value===old) return cancel()
    let swapped = false
    rows.forEach((row,p)=>{
      if (type==='gamepad' && p!==player) return
      const other = row.indexOf(value)
      if (other<0) return
      row[other] = old
      swapped = true
    })
    rows[player][index] = value
    save(swapped ? 'Swapped '+display(old)+' and '+display(value)+'.' : 'Assigned '+display(value)+'.')
    field(player,index).focus({preventScroll:true})
  }

  function listen(button,player,index) {
    const same = target?.button===button
    cancel()
    if (same) return
    target = {button,player,index}
    button.setAttribute('aria-pressed','true')
    button.textContent = '…'
    status.textContent = 'Press a new key or Escape to cancel.'
    if (type==='keyboard') return
    // Wait for a fresh press, including when the pad connects mid-capture.
    let previous = gamepads()[player]?.buttons.map(b=>b.pressed) ?? []
    function poll() {
      const pad = gamepads()[player]
      const message = (pad ? 'Press a button on' : 'Connect or wake')+' gamepad '+(player+1)+'. R3 resets the camera. Escape cancels.'
      if (message!==status.textContent) status.textContent = message
      const current = pad?.buttons.map(b=>b.pressed) ?? []
      const n = current.findIndex((pressed,i)=>pressed && !previous[i] && validButton(i))
      if (n>=0) return assign(n)
      previous = current
      frame = requestAnimationFrame(poll)
    }
    poll()
  }
  help.addEventListener('keydown',e=>{
    if (!target) return
    if (e.code==='Tab') return cancel()
    if (e.ctrlKey || e.metaKey || e.altKey) return
    e.preventDefault()
    if (e.code==='Escape') return cancel()
    if (type!=='keyboard' || e.repeat) return
    const key = e.code==='ShiftLeft' ? 'ShiftRight' : e.code
    if (validKey(key)) assign(key)
    else status.textContent = 'That key is reserved. Choose another or press Escape.'
  })
  help.addEventListener('close',cancel)
  const field = (player,index) => $('binding-'+player+'-'+index)
  function render() {
    cancel()
    for (const id of Object.keys(defaults)) $(id).setAttribute('aria-pressed',String(type===id))
    const body = $('bindings').tBodies[0]
    body.replaceChildren()
    function add(name,index,players) {
      const row = body.insertRow()
      row.insertCell().textContent = name
      for (const p of players) {
        const b = document.createElement('button')
        b.id = 'binding-'+p+'-'+index
        const value = display(bindings[type][p][index])
        showBinding(b,value)
        b.ariaLabel = (p===2 ? '' : 'Player '+(p+1)+' ')+name+', '+value
        b.onclick = () => listen(b,p,index)
        const cell = row.insertCell()
        cell.colSpan = p===2 ? 2 : 1
        cell.append(b)
      }
    }
    for (const i of [8,0,9,1,10,11,3,2,4,5,6,7]) add(actions[i],i,[0,1])
    if (type==='keyboard') {
      const heading = body.insertRow().insertCell()
      heading.colSpan = 3
      heading.className = 'shortcutHeading'
      heading.textContent = 'Website Shortcuts'
      Object.values(shortcuts).forEach(([,name],i)=>add(name,i,[2]))
    }
  }
  for (const id of Object.keys(defaults)) $(id).onclick = () => { cancel(); type = id; render() }
  $('defaults').onclick = () => {
    bindings[type] = structuredClone(defaults[type])
    save((type==='keyboard' ? 'Keyboard' : 'Gamepad')+' defaults restored.')
  }
  apply()
  render()
  return {
    key:code => keys.get(code==='ShiftLeft' ? 'ShiftRight' : code) ??
      (reserved.has(code) ? code : null),
    label,
    get gamepad() { return bindings.gamepad }
  }
}
