// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { serve } from '../server.js'
import { rom } from './harness.js'

function launchBrowser(args=[]) {
  const executablePath = [process.env.CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium','/usr/bin/google-chrome'].find(p => p && existsSync(p))
  return chromium.launch({headless:true,executablePath,args:['--enable-unsafe-swiftshader',...args]})
}

let server, browser, url
before(async () => {
  browser = await launchBrowser()
  server = await serve(0,rom)
  url = 'http://127.0.0.1:' + server.address().port
})
after(async () => { await browser?.close(); server?.close() })

// Replay fixtures intercept individual modules, so bypass offline caching.
function fixturePage(options) {
  return browser.newPage({serviceWorkers:'block',...options})
}

async function selectRom(page) {
  await page.waitForSelector('#openRom')
  await page.setInputFiles('#rom',{name:'game.sfc',mimeType:'application/octet-stream',buffer:rom})
}

// Keep the menu replay in the test harness. The shipped player shows the opening.
async function loadCourse(page) {
  await page.waitForFunction(()=>!document.querySelector('#ejectRom').disabled)
  await page.route('**/launch.js',route=>route.fulfill({contentType:'text/javascript',body:`
    import { introInput } from './launch.js?fixture'
    export function advance(game) {
      for (let n=0;n<=3100;n++) game.step(introInput(n),0,n!==3100)
    }
  `}),{times:1})
  await page.reload()
}

async function watchInput(page) {
  await page.route('**/console.js',async route=>{
    const response=await route.fetch()
    const body=(await response.text()).replace(/step\(one[^\n]+\{/, '$&\nwindow.liveFrame=(window.liveFrame||0)+1; if(one || two) window.lastInput=[one,two];')
    await route.fulfill({response,body})
  })
}

test('private Netplay verifies each ROM, swaps seats, reconnects and preserves offline saves',async t=>{
  const errors=[]
  async function open(link) {
    const page=await fixturePage({viewport:{width:960,height:640}})
    t.after(()=>page.close())
    page.setDefaultTimeout(15000)
    page.on('pageerror',e=>errors.push(e.message))
    await watchInput(page)
    await page.goto(link)
    await page.waitForSelector('#openRom')
    assert.equal(await page.isDisabled('#netplay'),true)
    await selectRom(page)
    await page.waitForSelector('#netplay:enabled')
    return page
  }
  const host=await open(url)
  await host.evaluate(()=>localStorage.setItem('dream-course-us-sram','untouched'))
  await host.click('#netplay')
  await host.click('#connectRoom')
  await host.waitForSelector('#roster select')
  assert.ok(await host.isDisabled('#resetSystem'))
  const link=await host.inputValue('#invite')
  assert.match(link,/#room=[a-zA-Z0-9_-]{32}$/)
  // Pasting an invite into a running player only changes the URL fragment.
  const other=await open(url)
  await other.goto(link)
  await other.waitForSelector('#room[open] #watchRoom')
  assert.equal(await other.textContent('#connectRoom'),'Join Game')
  await other.goBack()
  await other.waitForSelector('#room',{state:'hidden'})
  await other.goForward()
  await other.waitForSelector('#room[open] #watchRoom')
  await other.fill('#nickname','Second')
  await other.click('#connectRoom')
  await other.waitForSelector('#roster li:nth-child(2)')
  assert.equal(await other.isDisabled('#pause'),true)
  const watcher=await open(link)
  await watcher.click('#watchRoom')
  await watcher.waitForSelector('#roster li:nth-child(3)')
  assert.match(await watcher.textContent('#roomStatus'),/Spectator/)
  for (const page of [other,watcher]) {
    await page.click('#closeRoom')
    await page.keyboard.press('Enter')
  }
  await host.selectOption('#roster li:nth-child(3) select',{label:'1P'})
  await watcher.waitForFunction(()=>document.querySelector('#netplay').title==='1P · Your Turn')
  assert.equal(await host.evaluate(()=>window.lastInput),undefined)
  await watcher.keyboard.press('Enter')
  await host.waitForFunction(()=>window.lastInput?.[0]===8)
  const hasCheckpoint=()=>Object.keys(sessionStorage).some(key=>key.startsWith('dream-course-netplay-'))
  await host.waitForFunction(hasCheckpoint)
  assert.equal(await watcher.evaluate(hasCheckpoint),false)
  await host.click('#closeRoom')
  await host.click('#pause')
  await watcher.waitForSelector('#pause[aria-label="Resume (P)"]')
  await watcher.route('**/netplay.js',async route=>{
    const response=await route.fetch()
    const body=(await response.text()).replace('this.restore()', 'this.restore(); window.resumeFrame=this.frame')
    await route.fulfill({response,body})
  })
  await watcher.reload()
  await watcher.waitForFunction(()=>document.querySelector('#netplay').title==='1P · Paused')
  assert.equal(await watcher.evaluate(()=>window.resumeFrame),0)
  await host.click('#pause')
  await watcher.waitForSelector('#pause[aria-label="Pause (P)"]')
  await host.click('#netplay')
  await host.selectOption('#roster li:nth-child(3) select',{label:'Spectator'})
  await other.waitForFunction(()=>document.querySelector('#netplay').title==='2P · 1P Away')
  await watcher.waitForFunction(()=>document.querySelector('#netplay').title==='Spectator · 1P Away')
  await other.keyboard.down('Enter')
  await watcher.evaluate(()=>{window.lastInput=null; window.awayFrame=window.liveFrame})
  await watcher.waitForFunction(()=>window.liveFrame>=window.awayFrame+15)
  assert.equal(await watcher.evaluate(()=>window.lastInput),null)
  await other.keyboard.up('Enter')
  await host.selectOption('#roster li:nth-child(3) select',{label:'1P'})
  await watcher.waitForFunction(()=>document.querySelector('#netplay').title==='1P · Your Turn')
  await host.click('#leaveRoom')
  await other.waitForSelector('#pause:enabled')
  const hasResume=async()=>{
    const {cartridge}=await import('./storage.js')
    const bytes=await cartridge('read')
    const digest=await crypto.subtle.digest('SHA-256',bytes.subarray(bytes.length%0x8000))
    const hex=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')
    return !!await cartridge('read',null,'resume-snes9x-0.3.1:'+hex)
  }
  assert.ok(await host.evaluate(hasResume))
  assert.equal(await watcher.evaluate(hasResume),false)
  assert.equal(await other.evaluate(hasResume),false)
  assert.equal(await host.evaluate(()=>location.hash),'')
  assert.equal(await host.evaluate(()=>localStorage.getItem('dream-course-us-sram')),'untouched')
  assert.deepEqual(errors,[])
})

test('an invite pasted before ROM selection waits for the local ROM',async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  page.setDefaultTimeout(10000)
  await page.goto(url)
  await page.waitForSelector('#openRom')
  await page.goto(url+'/#room='+'a'.repeat(32))
  await page.waitForSelector('text=Choose Your ROM to Join Netplay')
  assert.equal(await page.isVisible('#room'),false)
  await selectRom(page)
  await page.waitForSelector('#room[open] #watchRoom')
  assert.equal(await page.textContent('#connectRoom'),'Join Game')
})

test('only the room creator persists shared battery progress, including after a host change',async t=>{
  const key='dream-course-us-sram'
  async function open(target) {
    const page=await fixturePage()
    t.after(()=>page.close())
    page.setDefaultTimeout(15000)
    await page.route('**/app.js',async route=>{
      const response=await route.fetch()
      await route.fulfill({response,body:await response.text()+
        '\nwindow.battery=()=>game.sram; window.flushSave=persist; window.currentRoom=room'})
    })
    await page.goto(target)
    await selectRom(page)
    await page.waitForSelector('#netplay:enabled')
    return page
  }
  const host=await open(url)
  await host.evaluate(()=>{window.battery()[8191]=77})
  await host.click('#netplay')
  await host.click('#connectRoom')
  await host.waitForSelector('#roster select')
  const guest=await open(await host.inputValue('#invite'))
  await guest.evaluate(key=>localStorage.setItem(key,'private'),key)
  await guest.click('#connectRoom')
  await guest.waitForFunction(()=>window.currentRoom.session?.ready && !window.currentRoom.session.syncing)
  assert.equal(await guest.evaluate(()=>window.battery()[8191]),77)
  await host.evaluate(()=>{window.battery()[8191]=99})
  await host.click('#leaveRoom')
  assert.equal(await host.evaluate(key=>atob(localStorage.getItem(key)).charCodeAt(8191),key),99)
  assert.equal(await host.evaluate(()=>window.battery()[8191]),99)
  await guest.waitForFunction(()=>window.currentRoom.session?.owner)
  await guest.evaluate(()=>{window.battery()[8191]=123;window.flushSave()})
  await guest.click('#leaveRoom')
  assert.equal(await guest.evaluate(key=>localStorage.getItem(key),key),'private')
})

for (const [name,path,replay] of [
  ['Grump’s Dream Course',process.env.GRUMP_ROM,'versus'],
  ['Kirby Bowl',process.env.KIRBY_BOWL_ROM,'intro'],
  ['European Dream Course',process.env.KDC_EU_ROM,'demo'],
]) test(name+' opens a course in HD with a separate battery save',{skip:!path},async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/app.js',async route=>{
    const response=await route.fetch()
    // The test replay below already passed the title screen.
    await route.fulfill({response,body:(await response.text()).replace('attract=!restored','attract=false')})
  })
  await page.route('**/launch.js',async route=>{
    const original=await (await route.fetch()).text()
    await route.fulfill({contentType:'text/javascript',body:original.replace(
      'export async function advance','async function unusedAdvance')+`
      export function advance(game) {
        const replay='${replay}', last=replay==='intro'?3000:2200
        for(let n=0;n<=last;n++) {
          // Stagger the dice rolls to avoid a tie on the handicap screen.
          if(replay==='versus') game.step(n%130<3 ? (n<1200 ? 8 : 256) : 0,n%117===77 ? 256 : 0,n!==last)
          else game.step(replay==='intro'?introInput(n):0,0,n!==last)
        }
      }
    `})
  })
  await page.goto(url)
  await page.waitForSelector('#openRom')
  await page.evaluate(()=>localStorage.setItem('dream-course-us-sram','original'))
  await page.setInputFiles('#rom',path)
  await page.waitForSelector('#game.orbit')
  await page.waitForFunction(()=>Object.keys(localStorage).some(key=>/^dream-course-sram-[a-f0-9]{64}$/.test(key)))
  assert.equal(await page.evaluate(()=>localStorage.getItem('dream-course-us-sram')),'original')
  assert.deepEqual(errors,[])
})

async function cancelThenConfirm(page,button) {
  const prompt=page.waitForEvent('dialog')
  const click=button.click()
  const dialog=await prompt
  await dialog.dismiss()
  await click
  assert.equal(dialog.type(),'confirm')
  assert.equal(await page.locator('#game.orbit').count(),1)
  page.once('dialog',dialog=>dialog.accept())
  await button.click()
}

test('a verified ROM stays local across reloads and can be ejected separately from saves',async t=>{
  const page=await fixturePage({viewport:{width:1280,height:720}})
  t.after(()=>page.close())
  page.setDefaultTimeout(10000)
  const unexpected=[]
  page.on('request',r=>{
    if(r.method()!=='GET'||r.url().includes('/cartridge')) unexpected.push(r.url())
  })
  await page.goto(url)
  assert.equal(await page.title(),'Dream Course HD – Play Kirby’s Dream Course Online')
  await page.waitForSelector('#openRom')
  await page.setInputFiles('#rom',{name:'bad.smc',mimeType:'application/octet-stream',buffer:Buffer.alloc(0x100000)})
  await page.waitForFunction(()=>document.querySelector('#notice span').textContent.includes('Kirby Bowl'))
  await page.reload()
  await selectRom(page)
  await page.waitForFunction(()=>!document.querySelector('#ejectRom').disabled)
  await loadCourse(page)
  await page.waitForSelector('#game.orbit')
  await page.click('#fullscreen')
  await page.waitForFunction(()=>document.fullscreenElement && document.querySelector('#game').width===1280)
  assert.deepEqual(await page.locator('#game').boundingBox(),{x:0,y:0,width:1280,height:720})
  await page.keyboard.press('f')
  await page.evaluate(()=>localStorage.setItem('dream-course-us-sram','test'))
  await cancelThenConfirm(page,page.getByRole('navigation').getByRole('button',{name:'Eject ROM'}))
  await page.waitForSelector('#openRom')
  assert.equal(await page.evaluate(()=>localStorage.getItem('dream-course-us-sram')),'test')
  assert.deepEqual(unexpected,[])
})

test('a missing renderer module shows an error and refresh recovers',async () => {
  const page=await fixturePage()
  page.setDefaultTimeout(10000)
  await page.route('**/rails.js',route=>route.fulfill({status:404}),{times:1})
  await page.goto(url)
  await page.getByText('A game file failed to load.',{exact:false}).waitFor()
  await page.route('**/xbrz.wasm',route=>route.fulfill({status:404}),{times:1})
  await page.reload()
  await page.getByText('Could not load xBRZ.',{exact:false}).waitFor()
  await page.reload()
  await selectRom(page)
  await page.waitForSelector('#pause:enabled')
  await page.close()
})

test('browser controls stay in place across title, course and pause',async () => {
  const page = await fixturePage()
  const errors = []
  page.on('pageerror',error => errors.push(error.message))
  page.setDefaultTimeout(10000)
  await page.goto(url)
  await selectRom(page)
  const toolbar = () => page.locator('header button:visible, #course button:visible').evaluateAll(nodes=>nodes.map(n=>n.id))
  const fixed = ['ejectRom','resetSystem','netplay','controls','pause','audio','fullscreen','perspective','light','hd','xbrz','widescreen','home']
  await page.waitForSelector('#pause:enabled')
  assert.deepEqual(await toolbar(),fixed)
  for(const width of [320,356,390,414,471,681,741]) {
    await page.setViewportSize({width,height:750})
    const strip=await page.locator('#course').boundingBox()
    assert.ok(strip.x>=0 && strip.x+strip.width<=width,'graphics controls fit at '+width)
    assert.ok(await page.evaluate(()=>document.querySelector('nav').getBoundingClientRect().right<=innerWidth),
      'toolbar fits at '+width)
  }
  await page.setViewportSize({width:1280,height:720})
  await loadCourse(page)
  await page.waitForSelector('#game.orbit')
  assert.deepEqual(await toolbar(),fixed)
  const light=page.getByRole('button',{name:'Accurate Lighting'})
  const background=id=>page.locator('#'+id).evaluate(el=>getComputedStyle(el).backgroundColor)
  assert.equal(await light.getAttribute('aria-pressed'),'false')
  const active=await background('hd')
  assert.equal(await background('perspective'),active)
  assert.notEqual(await background('light'),active)
  const game = page.locator('#game')
  const expectZoom=value=>page.waitForFunction(expected=>{
    const gl=document.querySelector('#game').getContext('webgl2')
    const program=gl.getParameter(gl.CURRENT_PROGRAM)
    return Math.round(gl.getUniform(program,gl.getUniformLocation(program,'zoom'))*100)===expected
  },value)
  const box = await game.boundingBox()
  await page.mouse.move(box.x+100,box.y+100)
  await page.mouse.down()
  await page.mouse.move(box.x+220,box.y+170)
  await page.mouse.up()
  await page.mouse.wheel(0,200)
  await expectZoom(89)
  await page.keyboard.press('t')
  assert.equal(await light.getAttribute('aria-pressed'),'true')
  assert.equal(await background('light'),active)
  await page.click('#xbrz')
  assert.equal(await page.getAttribute('#xbrz','aria-pressed'),'false')
  assert.equal(await page.getAttribute('#hd','aria-pressed'),'true')
  await page.keyboard.press('e')
  assert.equal(await page.getAttribute('#xbrz','aria-pressed'),'true')
  await page.keyboard.press('v')
  assert.ok(await page.isDisabled('#xbrz'))
  await page.keyboard.press('c')
  await page.keyboard.press('d')
  await expectZoom(89)
  await light.click()
  assert.equal(await page.locator('#cameraStatus').count(),0)
  assert.equal(await light.getAttribute('aria-pressed'),'false')
  await page.mouse.move(0,0)
  assert.equal(await background('light'),await background('hd'))
  assert.notEqual(await background('light'),active)
  await game.hover()
  await page.keyboard.press('t')
  await expectZoom(100)
  await page.mouse.wheel(0,200)
  await expectZoom(89)
  await page.keyboard.press('r')
  await expectZoom(100)
  await page.keyboard.press('t')
  await page.keyboard.press('p')
  await page.waitForSelector('#pause[aria-label="Resume (P)"]')
  assert.deepEqual(await toolbar(),fixed)
  await page.click('#pause')
  await page.click('#controls')
  assert.equal(await page.locator('#quick,#returnTitle,#startGame,#resume').count(),0)
  assert.deepEqual(errors,[])
  await page.close()
})

test('keyboard mappings swap across players and shortcuts, persist, and reset',async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  page.setDefaultTimeout(6000)
  await watchInput(page)
  await page.goto(url)
  await selectRom(page)
  await page.waitForSelector('#pause:enabled')
  await page.click('#controls')
  await page.click('#binding-0-8')
  await page.keyboard.press('n')
  assert.equal(await page.textContent('#binding-1-8'),'X')
  await page.click('#binding-0-7')
  await page.keyboard.press('d')
  assert.equal(await page.getAttribute('#binding-2-3 use','href'),'#directionArrow')
  assert.match(await page.getAttribute('#binding-2-3','aria-label'),/Right Arrow/)
  await page.click('#binding-0-3')
  await page.keyboard.press('Escape')
  assert.equal(await page.textContent('#binding-0-3'),'Enter')
  // Simulate settings saved before the xBRZ shortcut was added.
  await page.evaluate(()=>{
    const key='dream-course-controls-v1'
    const saved=JSON.parse(localStorage.getItem(key))
    saved.keyboard[2].pop()
    localStorage.setItem(key,JSON.stringify(saved))
  })
  await page.reload()
  await page.waitForSelector('#pause:enabled')
  await page.keyboard.press('e')
  assert.equal(await page.getAttribute('#xbrz','aria-pressed'),'false')
  await page.keyboard.press('d')
  await page.waitForFunction(()=>window.lastInput?.[0]===128)
  assert.equal(await page.getAttribute('#widescreen','aria-pressed'),'true')
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.getAttribute('#widescreen','aria-pressed'),'false')
  await page.keyboard.press('x')
  await page.waitForFunction(()=>window.lastInput?.[1]===256)
  await page.click('#controls')
  await page.click('#defaults')
  assert.equal(await page.textContent('#binding-0-8'),'X')
  assert.equal(await page.getAttribute('#binding-0-7 use','href'),'#directionArrow')
})

test('gamepads work immediately, including late connections and per-player remapping',async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  page.setDefaultTimeout(6000)
  await watchInput(page)
  await page.goto(url)
  await selectRom(page)
  await page.waitForSelector('#pause:enabled')
  await page.evaluate(()=>{
    const pad=()=>({axes:[0,0,0,0],buttons:Array.from({length:17},()=>({pressed:false}))})
    const a=pad(), b=pad()
    navigator.getGamepads=()=>[null,a,b,null]
    a.buttons[9].pressed=true
    b.buttons[1].pressed=true
  })
  await page.waitForFunction(()=>window.lastInput?.[0]===8 && window.lastInput[1]===256)
  await page.evaluate(()=>{
    const [,a,b]=navigator.getGamepads()
    a.buttons[9].pressed=b.buttons[1].pressed=false
    a.axes[0]=-1
  })
  await page.waitForFunction(()=>window.lastInput?.[0]===64)
  await page.click('#controls')
  await page.click('#gamepad')
  for (const player of [0,1]) {
    for (const [index,shape] of [[8,'Circle'],[0,'Cross'],[9,'Triangle'],[1,'Square']]) {
      const button=page.locator('#binding-'+player+'-'+index)
      assert.equal(await button.locator('use').getAttribute('href'),'#ps'+shape)
      assert.ok((await button.getAttribute('aria-label')).endsWith(shape))
    }
  }
  await page.click('#binding-0-8')
  await page.evaluate(()=>navigator.getGamepads()[1].buttons[0].pressed=true)
  await page.waitForSelector('#binding-0-8 use[href="#psCross"]',{state:'attached'})
  assert.equal(await page.getAttribute('#binding-1-8 use','href'),'#psCircle')
  await page.evaluate(()=>navigator.getGamepads()[1].axes[0]=0)
  await page.click('#closeHelp')
  await page.waitForFunction(()=>window.lastInput?.[0]===256)
  await page.reload()
  await page.waitForSelector('#pause:enabled')
  await page.click('#controls')
  await page.click('#gamepad')
  assert.equal(await page.getAttribute('#binding-0-8 use','href'),'#psCross')
  await page.click('#defaults')
  assert.equal(await page.getAttribute('#binding-0-8 use','href'),'#psCircle')
})

test('fullscreen tools appear at the edges without resizing the game',async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  page.setDefaultTimeout(6000)
  await page.goto(url)
  await selectRom(page)
  await page.waitForSelector('#pause:enabled')
  await page.keyboard.press('f')
  await page.mouse.move(600,400)
  await page.waitForFunction(()=>!!document.fullscreenElement)
  await page.waitForSelector('header',{state:'hidden'})
  const game=page.locator('#game')
  const area=await game.boundingBox()
  await page.mouse.move(600,718)
  await page.waitForSelector('#home')
  assert.deepEqual(await game.boundingBox(),area)
  await page.mouse.move(600,2)
  await page.waitForSelector('#ejectRom:enabled')
  await page.click('#controls')
  await page.waitForSelector('#bindings')
  await page.click('#closeHelp')
  await page.keyboard.press('f')
  await page.waitForFunction(()=>!document.fullscreenElement)
  assert.equal(await page.isVisible('#controls'),true)
})

test('permitted audio starts automatically on reload, blocked audio waits for a click',async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  page.setDefaultTimeout(6000)
  await page.addInitScript(()=>{
    let clicked=false
    addEventListener('click',event=>{ if (event.isTrusted) clicked=true },true)
    window.AudioContext=class {
      state='suspended'
      sampleRate=48000
      currentTime=0
      constructor(){ window.played=0 }
      resume(){
        if (sessionStorage.block && !clicked) return Promise.reject(new Error('Blocked'))
        this.state='running'
        this.onstatechange()
        return Promise.resolve()
      }
      suspend(){this.state='suspended'}
      createBuffer(){return {getChannelData:()=>[]}}
      createBufferSource(){return {connect(){},start(){window.played++}}}
    }
  })
  await page.goto(url)
  await selectRom(page)
  await page.waitForFunction(()=>!document.querySelector('#ejectRom').disabled)
  await page.reload()
  await page.waitForFunction(()=>window.played>0)
  await page.evaluate(()=>sessionStorage.block=1)
  await page.reload()
  await page.waitForSelector('#pause:enabled')
  assert.equal(await page.evaluate(()=>window.played),0)
  await page.waitForSelector('#audio[aria-label="Enable Sound (M)"]')
  await page.click('#audio')
  await page.waitForFunction(()=>window.played>0)
  await page.waitForSelector('#audio[aria-label="Mute (M)"]')
})

test('installed player assets and a local cartridge work offline',async t=>{
  const page=await browser.newPage()
  t.after(()=>page.close())
  page.setDefaultTimeout(15000)
  await page.goto(url)
  await selectRom(page)
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller && !document.querySelector('#ejectRom').disabled)
  const paths=await page.evaluate(async()=> (await (await caches.open('dream-course-hd:'+location.origin+'/')).keys()).map(r=>new URL(r.url).pathname))
  assert.ok(paths.includes('/snes9x.wasm') && !paths.includes('/cartridge'))
  await page.context().setOffline(true)
  await page.reload()
  await page.waitForSelector('#pause:enabled')
  const manifest=await page.evaluate(async()=> (await fetch('manifest.webmanifest')).json())
  assert.equal(manifest.display,'standalone')
  assert.equal(manifest.name,'Dream Course HD')
})

test('portrait touch controls stay in place through Start and pause',async t=>{
  const page=await fixturePage({isMobile:true,hasTouch:true,viewport:{width:320,height:740}})
  t.after(()=>page.close())
  await watchInput(page)
  await page.goto(url)
  await selectRom(page)
  await page.waitForSelector('#pause:enabled')
  await page.evaluate(()=>document.fonts.ready)
  const touch=page.locator('#touch')
  const box=await touch.boundingBox()
  assert.ok(box && box.x>=0 && box.x+box.width<=320)
  assert.equal(await page.evaluate(()=>document.body.scrollWidth),320)
  await page.tap('#touch [data-pad="Enter"]')
  await page.waitForFunction(()=>window.lastInput?.[0]===8)
  assert.deepEqual(await touch.boundingBox(),box)
  await page.tap('#pause')
  assert.equal(await touch.evaluate(el=>el.inert),true)
  assert.deepEqual(await touch.boundingBox(),box)
  await page.tap('#pause')
  assert.equal(await touch.evaluate(el=>el.inert),false)
  for (const width of [320,390,430]) {
    await page.setViewportSize({width,height:800})
    for(const ratio of [16/9,256/224]) {
      await page.waitForFunction(([w,r])=>{
        const rect=document.querySelector('#game').getBoundingClientRect()
        return Math.abs(rect.width-w)<1 && Math.abs(rect.height-w/r)<1 && Math.abs(rect.x)<1
      },[width,ratio])
      await page.tap('#widescreen')
    }
  }
  await page.tap('#fullscreen')
  await page.waitForFunction(()=>document.body.classList.contains('immersive') && !document.body.classList.contains('show-tools'))
  for(const viewport of [{width:390,height:800},{width:800,height:390},{width:568,height:320}]) {
    await page.setViewportSize(viewport)
    assert.equal(await page.isVisible('#course'),viewport.height>viewport.width)
    assert.equal(await page.locator('header').evaluate(el=>getComputedStyle(el).backgroundImage),'none')
    if (viewport.width>viewport.height)
      assert.deepEqual(await page.locator('nav,#touch').evaluateAll(nodes=>nodes.map(n=>getComputedStyle(n).opacity)),['0.8','0.8'])
    await page.waitForFunction(()=>[...document.querySelectorAll('header button,#touch button')].every(b=>{
      const r=b.getBoundingClientRect()
      return r.width && document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===b
    }))
  }
  await page.tap('#fullscreen')
  await page.waitForSelector('#course')
})

test('paused camera redraws without advancing the emulator',async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  page.setDefaultTimeout(10000)
  await page.route('**/console.js',async route=>{
    const response=await route.fetch()
    const body=(await response.text()).replace(/step\(one[^\n]+\{/, '$&\nwindow.steps=(window.steps??0)+1;')
    await route.fulfill({response,body})
  })
  await page.goto(url)
  await selectRom(page)
  await loadCourse(page)
  await page.waitForSelector('#game.orbit')
  await page.keyboard.press('p')
  await page.waitForSelector('#pause[aria-label="Resume (P)"]')
  const steps=await page.evaluate(()=>window.steps)
  assert.ok(steps>0)
  const game=page.locator('#game')
  const home=await game.screenshot()
  const {x,y,width,height}=await game.boundingBox()
  const checkMoved=async()=>{
    assert.ok(!home.equals(await game.screenshot()))
    await page.keyboard.press('r')
    assert.ok(home.equals(await game.screenshot()))
  }
  for (const button of ['left','right']) {
    await page.mouse.move(x+width/2,y+height/2)
    await page.mouse.down({button})
    await page.mouse.move(x+width/2+70,y+height/2+30)
    await page.mouse.up({button})
    await checkMoved()
  }
  await page.mouse.wheel(0,150)
  await checkMoved()
  await page.keyboard.down('Equal')
  await page.waitForFunction(()=>{
    const gl=document.querySelector('#game').getContext('webgl2')
    const p=gl.getParameter(gl.CURRENT_PROGRAM)
    return gl.getUniform(p,gl.getUniformLocation(p,'zoom'))>1.02
  })
  await page.keyboard.up('Equal')
  await checkMoved()
  assert.equal(await page.evaluate(()=>window.steps),steps)
  await page.click('#pause')
  await page.waitForFunction(n=>window.steps>n,steps)
})

test('reload resumes local play and camera settings while system reset keeps the battery',async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  page.setDefaultTimeout(8000)
  await page.route('**/renderer.js',async route=>{
    const response=await route.fetch()
    await route.fulfill({response,body:(await response.text()).replace('draw(memory) {',
      'draw(memory) { window.view=this.camera;')})
  })
  await page.route('**/launch.js',route=>route.fulfill({contentType:'text/javascript',body:`
    import { introInput } from './launch.js?fixture'
    export function advance(game) {
      for(let n=0;n<320;n++) game.step(0,0,n!==319)
      const step=game.step
      game.step=(one,...args)=>{
        if(one===8) {
          game.step=step
          for(let n=320;n<3100;n++) step(introInput(n),0,true)
        }
        return step(one,...args)
      }
    }
  `}),{times:1})
  await page.goto(url)
  await selectRom(page)
  await page.waitForSelector('#ejectRom:enabled')
  await page.keyboard.press('Enter')
  await page.waitForSelector('#game.orbit')
  await page.click('#light')
  await page.click('#xbrz')
  await page.evaluate(()=>Object.assign(window.view,{yaw:65,pitch:42,zoom:.75,panX:13,panY:-9}))
  await page.reload()
  await page.waitForSelector('#game.orbit')
  assert.equal(await page.getAttribute('#xbrz','aria-pressed'),'false')
  assert.equal(await page.getAttribute('#light','aria-pressed'),'true')
  assert.deepEqual(await page.evaluate(()=>['yaw','pitch','zoom','panX','panY'].map(k=>window.view[k])),[65,42,.75,13,-9])
  const battery=await page.evaluate(()=>localStorage.getItem('dream-course-us-sram'))
  assert.ok(battery)
  await cancelThenConfirm(page,page.locator('#resetSystem'))
  await page.waitForSelector('#resetSystem:enabled')
  await page.reload()
  await page.waitForSelector('#pause:enabled')
  assert.equal(await page.locator('#game.orbit').count(),0)
  assert.equal(await page.evaluate(()=>localStorage.getItem('dream-course-us-sram')),battery)
})

test('opening a ROM and reloading both start with the first video frame',async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  await watchInput(page)
  await page.addInitScript(()=>{
    // Record the number of emulated frames before normal playback starts.
    new MutationObserver(()=>{
      if (document.getElementById('pause')?.disabled===false)
        window.initialFrame ??= window.liveFrame
    }).observe(document,{subtree:true,attributes:true,attributeFilter:['disabled']})
  })
  await page.goto(url)
  await selectRom(page)
  for (const reload of [false,true]) {
    if (reload) await page.reload()
    await page.waitForSelector('#ejectRom:enabled')
    await page.waitForFunction(()=>window.liveFrame>=3)
    assert.equal(await page.evaluate(()=>window.initialFrame),1)
  }
})

test('clicking the opening enables audio without pressing Start or overriding mute',async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  await watchInput(page)
  page.setDefaultTimeout(10000)
  await page.addInitScript(()=>{
    window.AudioContext=class extends AudioContext {
      constructor(options) {
        super(options)
        window.gameAudio=this
      }
    }
  })
  await page.goto(url)
  await selectRom(page)
  await page.waitForSelector('#pause:enabled')
  await page.click('#game')
  await page.waitForFunction(()=>window.gameAudio?.state==='running')
  assert.equal(await page.evaluate(()=>window.lastInput),undefined)
  await page.click('#audio')
  await page.waitForFunction(()=>window.gameAudio.state==='suspended')
  await page.click('#game')
  assert.equal(await page.evaluate(()=>window.gameAudio.state),'suspended')
  assert.equal(await page.evaluate(()=>window.lastInput),undefined)
  await page.keyboard.press('Enter')
  await page.waitForFunction(()=>window.lastInput?.[0]===8)
})

test('the title advances unattended and Start returns from its demo without a save',async()=>{
  const page=await fixturePage()
  // Skip the wait before the first title demo, then run the real player.
  await page.route('**/launch.js',route=>route.fulfill({contentType:'text/javascript',body:`
    export function advance(game) {
      for(let n=0;n<=1540;n++) game.step(0,0,n!==1540)
    }
  `}))
  await page.goto(url)
  await selectRom(page)
  await page.waitForSelector('#game.orbit',{timeout:10000})
  await page.keyboard.press('Enter')
  await page.waitForSelector('#game.orbit',{state:'hidden',timeout:5000})
  await page.waitForSelector('#pause:enabled')
  assert.equal(await page.evaluate(()=>localStorage.length),0)
  await page.close()
})

test('HD toggles resolution and anti-aliasing together without resizing the game frame',async () => {
  const page = await fixturePage({viewport:{width:1024,height:960},deviceScaleFactor:1.5})
  page.setDefaultTimeout(10000)
  await page.goto(url)
  await selectRom(page)
  await loadCourse(page)
  await page.waitForSelector('#game.orbit')
  await page.click('#widescreen')
  async function checkSize(hd) {
    await page.waitForFunction(enabled => {
      const canvas = document.querySelector('#game')
      const rect = canvas.getBoundingClientRect()
      const w = enabled ? Math.round(rect.width*devicePixelRatio) : 256
      const h = enabled ? Math.round(rect.height*devicePixelRatio) : 224
      const gl = canvas.getContext('webgl2')
      const program = gl.getParameter(gl.CURRENT_PROGRAM)
      const fit = document.fullscreenElement ? rect.width===800 && rect.height===700 :
        Math.round(rect.width*devicePixelRatio)%256===0 && Math.round(rect.height*devicePixelRatio)%224===0
      return fit &&
        gl.drawingBufferWidth === w && gl.drawingBufferHeight === h &&
        gl.getUniform(program,gl.getUniformLocation(program,'antialias')) === enabled &&
        gl.getParameter(gl.VIEWPORT).join() === [0,0,w,h].join()
    },hd)
    assert.equal(await page.getAttribute('#hd','aria-pressed'),String(hd))
  }
  await checkSize(true)
  const perspective=page.locator('#perspective')
  assert.equal(await page.locator('#aa,#upscale').count(),0)
  assert.equal(await perspective.getAttribute('aria-pressed'),'true')
  assert.deepEqual(await page.evaluate(()=>{
    const gl=document.querySelector('#game').getContext('webgl2')
    const p=gl.getParameter(gl.CURRENT_PROGRAM)
    return ['perspective','upscale','lighting'].map(name=>gl.getUniform(p,gl.getUniformLocation(p,name)))
  }),[true,true,false])
  await perspective.click()
  assert.equal(await perspective.getAttribute('aria-pressed'),'false')
  const frame = page.locator('#frame')
  const windowed = await frame.boundingBox()
  await page.getByRole('button',{name:'HD',exact:true}).click()
  await checkSize(false)
  assert.deepEqual(await frame.boundingBox(),windowed)
  await perspective.click()
  await page.keyboard.press('v')
  await checkSize(true)
  assert.equal(await perspective.getAttribute('aria-pressed'),'true')
  assert.deepEqual(await frame.boundingBox(),windowed)
  await page.keyboard.press('p')
  await page.setViewportSize({width:800,height:728})
  await page.waitForFunction(() => document.querySelector('#game').height === 448*devicePixelRatio)
  await checkSize(true)
  await page.keyboard.press('f')
  await page.waitForFunction(() => document.fullscreenElement && document.querySelector('#game').width===1200)
  await checkSize(true)
  const fullscreen = await frame.boundingBox()
  await page.keyboard.press('v')
  await checkSize(false)
  await page.keyboard.press('v')
  await checkSize(true)
  await page.keyboard.press('c')
  assert.equal(await perspective.getAttribute('aria-pressed'),'false')
  assert.deepEqual(await frame.boundingBox(),fullscreen)
  await page.close()
})

test('Widescreen defaults on, centers menus between black bars and expands courses at 125%',async t => {
  // Page emulation alone misses rounding in Chrome's compositor.
  const scaled=await launchBrowser(['--force-device-scale-factor=1.25'])
  t.after(()=>scaled.close())
  const page=await scaled.newPage({serviceWorkers:"block",viewport:{width:1280,height:920},deviceScaleFactor:1.25})
  page.setDefaultTimeout(10000)
  // The opening starts on a black frame. Compare the title at a known
  // point instead of relying on how long the browser takes to resize.
  await page.route('**/launch.js',route=>route.fulfill({contentType:'text/javascript',body:`
    import { advance as start } from './launch.js?fixture'
    export function advance(game) { return start(game,{toTitle:true}) }
  `}),{times:1})
  await page.goto(url)
  await selectRom(page)
  await page.waitForSelector('#pause:enabled')
  const wide=page.locator('#widescreen')
  const size=()=>page.locator('#game').evaluate(canvas=>{
    const rect=canvas.getBoundingClientRect()
    return [canvas.width,canvas.height,Math.round(rect.width*devicePixelRatio),Math.round(rect.height*devicePixelRatio)]
  })
  assert.equal(await wide.getAttribute('aria-pressed'),'true')
  assert.deepEqual(await size(),[1194,672,1194,672])
  // Changing the aspect ratio must not alter the filtered title image.
  await page.evaluate(()=>{
    const gl=document.querySelector('#game').getContext('webgl2')
    function toggle() {
      document.querySelector('#widescreen').click()
      const w=gl.drawingBufferWidth, h=gl.drawingBufferHeight
      const pixels=new Uint32Array(w*h)
      gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(pixels.buffer))
      return pixels
    }
    const normal=toggle(), wide=toggle()
    const black=0xff000000
    if(!normal.some(pixel=>pixel!==black)) throw Error('Missing title')
    for(let y=0;y<672;y++) for(let x=0;x<1194;x++) {
      const col=x-213
      const expected=col<0 || col>=768 ? black : normal[768*y+col]
      if(wide[1194*y+x]!==expected) throw Error('Menu or side bar mismatch at '+[x,y])
    }
  })
  await loadCourse(page)
  await page.waitForSelector('#game.orbit')
  assert.deepEqual(await size(),[1194,672,1194,672])
  await page.keyboard.press('p')
  // Compare the displayed pixels to the frozen frame in both projections.
  // A duplicated column on slopes can leave the WebGL buffer unchanged.
  async function checkDisplayPixels() {
    // Compare the compositor to the very same draw. The last frame
    // presented before pausing can be one simulation tick behind.
    await page.evaluate(()=>{
      const game=document.querySelector('#game'), rect=game.getBoundingClientRect()
      const canvas=document.createElement('canvas')
      canvas.width=Math.round(rect.width*devicePixelRatio)
      canvas.height=Math.round(rect.height*devicePixelRatio)
      const ctx=canvas.getContext('2d')
      document.querySelector('#home').click()
      ctx.imageSmoothingEnabled=false
      ctx.drawImage(game,0,0,canvas.width,canvas.height)
      window.expectedFrame=ctx.getImageData(0,0,canvas.width,canvas.height)
    })
    const screenshot=await page.screenshot()
    await page.evaluate(async png=>{
      const image=await createImageBitmap(await (await fetch('data:image/png;base64,'+png)).blob())
      const game=document.querySelector('#game'), rect=game.getBoundingClientRect()
      const canvas=document.createElement('canvas')
      const w=canvas.width=Math.round(rect.width*devicePixelRatio)
      const h=canvas.height=Math.round(rect.height*devicePixelRatio)
      const ctx=canvas.getContext('2d')
      ctx.drawImage(image,-Math.round(rect.x*devicePixelRatio),-Math.round(rect.y*devicePixelRatio))
      const actual=new Uint32Array(ctx.getImageData(0,0,w,h).data.buffer)
      const expected=new Uint32Array(window.expectedFrame.data.buffer)
      delete window.expectedFrame
      const i=actual.findIndex((pixel,i)=>pixel!==expected[i])
      if(i>=0) throw Error('Composited pixel mismatch at '+[i%w,Math.floor(i/w)]+
        ' got '+actual[i].toString(16)+' expected '+expected[i].toString(16)+
        ' total '+actual.filter((pixel,j)=>pixel!==expected[j]).length)
    },screenshot.toString('base64'))
  }
  for(const hd of [true,false]) {
    assert.equal(await page.getAttribute('#hd','aria-pressed'),String(hd))
    await checkDisplayPixels()
    await page.keyboard.press('c')
    await checkDisplayPixels()
    await page.keyboard.press('c')
    await page.keyboard.press('v')
  }
  await wide.click()
  assert.deepEqual(await size(),[768,672,768,672])

  // Compare the middle of the course and HUD, away from the zoomed sky.
  await page.evaluate(()=>{
    const game=document.querySelector('#game'), gl=game.getContext('webgl2')
    function capture(width,scale) {
      const w=width*scale, h=224*scale
      if(game.width!==w || game.height!==h) throw Error('Wrong drawing buffer size')
      const pixels=new Uint32Array(w*h)
      gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(pixels.buffer))
      if(gl.getError()) throw Error('WebGL error')
      return pixels
    }
    for(const scale of [3,1]) {
      document.querySelector(scale===3?'#home':'#hd').click()
      const normal=capture(256,scale)
      document.querySelector('#widescreen').click()
      const wide=capture(398,scale)
      const left=new Set(), right=new Set()
      let changed=0
      for(let y=0;y<224*scale;y++) {
        const row=y*398*scale
        for(let x=0;x<71*scale;x++) {
          left.add(wide[row+x])
          right.add(wide[row+327*scale+x])
        }
        if(y<52*scale || y>184*scale) continue
        for(let x=20*scale;x<236*scale;x++)
          if(normal[y*256*scale+x]!==wide[row+71*scale+x]) changed++
      }
      if(changed>normal.length*.002 || Math.min(left.size,right.size)<10)
        throw Error('Widescreen framing changed: '+[changed,left.size,right.size])
      document.querySelector('#widescreen').click()
    }
  })
  await page.keyboard.press('c')
  await page.keyboard.press('d')
  assert.deepEqual(await size(),[398,224,1194,672])
  await page.reload()
  await page.waitForSelector('#pause:enabled')
  assert.deepEqual(await size(),[398,224,1194,672])
  assert.equal(await page.getAttribute('#hd','aria-pressed'),'false')
  assert.equal(await page.getAttribute('#perspective','aria-pressed'),'false')
  assert.equal(await wide.getAttribute('aria-pressed'),'true')
  await page.close()
})

test('HD resamples fractional xBRZ edges without dark fringes or integer-scale blur',async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  await page.route('**/app.js',r=>r.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  await page.evaluate(async()=>{
    const {Renderer}=await import('/renderer.js')
    const r=new Renderer(document.createElement('canvas')), gl=r.gl
    const frame=new Uint32Array(256*224).fill(0xff000000)
    for(let y=0;y<224;y++) {
      frame.fill(0xffffffff,y*256+128,(y+1)*256)
      r.art.pixels.fill(0xffffffff,(y+262)*512+130,(y+262)*512+258)
    }
    function check(x,red,green) {
      const pixel=new Uint8Array(4)
      gl.readPixels(x,336,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
      if(Math.abs(pixel[0]-red)>1 || Math.abs(pixel[1]-green)>1 || Math.abs(pixel[2]-green)>1)
        throw Error('Unexpected xBRZ edge at '+x+' in '+gl.drawingBufferWidth+'px view: '+pixel)
    }
    // The black/white boundary falls between two samples at 3x and
    // exactly through the center of a sample in an odd-width window.
    for(const width of [768,769]) {
      r.resize(width,672,true)
      r.draw({registers:[],frame:new Uint8Array(frame.buffer)})
      check(383,0,0)
      check(384,width===768?255:128,width===768?255:128)
      check(385,255,255)
    }
    // Native art blends only the pixel straddling the boundary.
    r.artTexture.xbrz=false
    r.draw({registers:[],frame:new Uint8Array(frame.buffer)})
    check(383,0,0)
    check(384,128,128)
    check(385,255,255)
    // Two one-texel eyes at different subpixel offsets keep equal ink.
    const eyes=new Uint32Array(frame.length).fill(0xffffffff)
    for(let y=0;y<224;y++) {
      eyes[y*256+123]=eyes[y*256+128]=0xff000000
    }
    r.resize(850,672,true)
    r.draw({registers:[],frame:new Uint8Array(eyes.buffer)})
    for(const x of [123,128]) {
      const pixels=new Uint8Array(4*6)
      gl.readPixels(Math.floor(x*850/256)-1,336,6,1,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      let ink=0
      for(let i=0;i<pixels.length;i+=4) ink+=1-pixels[i]/255
      if(Math.abs(ink-850/256)>.01) throw Error('Unexpected native eye width: '+ink)
    }
    r.resize(769,672,true)
    r.artTexture.xbrz=true
    r.draw({registers:[],frame:new Uint8Array(frame.buffer)})
    check(384,128,128)
    // A white overlay fading into transparency over red must keep
    // the red channel at full intensity throughout the transition.
    r.artTexture.update(r.art)
    r.overlay(r.mask.fill(1))
    gl.uniform1i(r.u.nativeView,false)
    gl.uniform1i(r.u.filtered,true)
    gl.uniform1i(r.u.pass,3)
    gl.clearColor(1,0,0,1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.TRIANGLES,0,3)
    check(384,255,128)
    // At 1080p the center of screen row 607 lands on native row
    // boundary 126. Its two neighbors must contribute equally.
    gl.disable(gl.BLEND)
    r.widescreen=true
    r.resize(1920,1080,true)
    frame.fill(0xff000000,0,126*256)
    frame.fill(0xffffffff,126*256)
    r.draw({registers:[],frame:new Uint8Array(frame.buffer)})
    const edge=new Uint8Array(12)
    gl.readPixels(960,471,1,3,gl.RGBA,gl.UNSIGNED_BYTE,edge)
    if(edge[0]!==255 || Math.abs(edge[4]-128)>1 || edge[8]!==0)
      throw Error('Discontinuous menu sampling at 1080p: '+edge)
  })
})

test('both eyes keep equal coverage across a one-pixel perspective pan',async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  await page.route('**/app.js',r=>r.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  await page.evaluate(async()=>{
    const {boot}=await import('/console.js'), {introInput}=await import('/launch.js')
    const {Renderer}=await import('/renderer.js')
    const game=await boot(createSnes9xModule,new Uint8Array(await (await fetch('/cartridge')).arrayBuffer()))
    for(let n=0;n<=2880;n++) game.step(introInput(n),0,n!==2880)
    const r=new Renderer(document.createElement('canvas')), gl=r.gl
    r.widescreen=r.camera.perspective=true
    r.resize(1592,896,true)
    r.camera.zoom=.9
    // On the first tee a one-pixel eye spans 3.6 display pixels.
    // The red channel runs from 255 on the face to 24 in the eyes.
    const row=new Uint8Array(16*4)
    for(let i=0;i<=8;i++) {
      r.camera.panX=i/32
      r.draw(game.memory)
      gl.readPixels(790,896-1-418,16,1,gl.RGBA,gl.UNSIGNED_BYTE,row)
      for(const x of [0,8]) {
        let width=0
        for(let j=x;j<x+8;j++) width+=(255-row[j*4])/231
        if(Math.abs(width-3.6)>.02) throw Error('Eye width '+width+' at pan '+i)
      }
    }
  })
})

const demo9Inputs=[[320,8],[435,32],[465,32],[500,256],[620,32],
  [645,128],[670,128],[695,128],[730,256]]

test('Demo 9 at 125% preserves text pixels, the cup and the return to the menu',async () => {
  const page=await fixturePage({deviceScaleFactor:1.25})
  // Stop on the actual “Objects” caption. The page still does its own
  // layout, resizing and rendering while the simulation is frozen.
  await page.route('**/launch.js',route=>route.fulfill({contentType:'text/javascript',body:`
    export function advance(game) {
      window.demo={...game}
      const inputs=new Map(${JSON.stringify(demo9Inputs)})
      for(let n=0;n<=1150;n++) game.step(inputs.get(n)||inputs.get(n-1)||0,0,n!==1150)
      game.step=()=>new Int16Array()
    }
  `}))
  await page.goto(url)
  await selectRom(page)
  await page.waitForSelector('#pause:enabled')
  await page.keyboard.press('c')
  await page.keyboard.press('d')
  for(const [width,height,scale,margin] of [[1280,920,3,0],[1201,972,4,0],[1280,920,3,71]]) {
    await page.setViewportSize({width,height})
    if(margin) await page.keyboard.press('d')
    await page.waitForFunction(w=>document.querySelector('#game').width===w,(256+2*margin)*scale)
    for(const hd of [true,false]) {
      assert.equal(await page.getAttribute('#hd','aria-pressed'),String(hd))
      // Inspect the browser's composited pixels. Reading the WebGL
      // buffer alone would miss fractional scaling by the browser.
      const screenshot=await page.screenshot()
      const glyph=await page.evaluate(async ([png,scale,margin])=>{
        const image=await createImageBitmap(await (await fetch('data:image/png;base64,'+png)).blob())
        const {x,y}=document.querySelector('#game').getBoundingClientRect()
        const canvas=document.createElement('canvas')
        canvas.width=6*scale
        canvas.height=7*scale
        const ctx=canvas.getContext('2d')
        ctx.drawImage(image,-Math.round(x*devicePixelRatio)-(97+margin)*scale,-Math.round(y*devicePixelRatio)-167*scale)
        const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data
        return Array.from({length:canvas.height},(_,y)=>Array.from({length:canvas.width},
          (_,x)=>pixels[4*(y*canvas.width+x)]>128?'#':'.').join(''))
      },[screenshot.toString('base64'),scale,margin])
      const cap='.####.', sides='#....#'
      const rows=[cap,sides,sides,sides,sides,sides,cap]
      if (hd) {
        const mid=Math.floor(scale/2)
        assert.deepEqual(rows.map((_,y)=>Array.from({length:6},(_,x)=>glyph[y*scale+mid][x*scale+mid]).join('')),rows)
        // The four diagonal joins of the O should be continuous.
        for (const x of [scale,5*scale]) for (const y of [scale,6*scale])
          for (const row of [y-1,y]) assert.equal(glyph[row].slice(x-1,x+1),'##')
      } else assert.deepEqual(glyph,rows.flatMap(row=>Array(scale).fill(row.replace(/./g,c=>c.repeat(scale)))))
      await page.keyboard.press('v')
    }
  }
  // The course stays in memory when the console returns to Demo Play
  // Select. The menu must still take the native path during its fade.
  assert.deepEqual(await page.evaluate(async()=>{
    const {courseFrame}=await import('/console.js')
    const ids=[]
    for(let n=1151;n<=3700;n++) {
      if(n===3536) {
        window.demo.step()
        const {spriteView,billboards}=await import('/sprites.js')
        const {Terrain}=await import('/terrain.js')
        const m=window.demo.memory, field=courseFrame(m), view=spriteView(m,0)
        if(!view.items.some(o=>o.layout===0xd3c9)) throw Error('Missing cup mask fixture')
        const terrain=new Terrain(m,field)
        for(const hd of [false,true]) {
          const tiles=billboards(view,field,terrain,hd).filter((_,i)=>i%8===6)
          if(tiles.includes(0x3f02)===hd || tiles.some(t=>[0x0aac,0x4aac,0x04ae].includes(t)))
            throw Error('Wrong cup layers for HD='+hd)
        }
        continue
      }
      const sample=[3593,3615,3700].includes(n)
      window.demo.step(0,0,!sample)
      if(sample) ids.push(courseFrame(window.demo.memory,true)?.id ?? null)
    }
    return ids
  }),[178,null,null])
  await page.close()
})

test('Demo 10 keeps the offscreen player and the entire OB label in widescreen',async()=>{
  const page=await fixturePage()
  await page.route('**/app.js',route=>route.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  await page.evaluate(async()=>{
    const {boot}=await import('/console.js')
    const {Renderer}=await import('/renderer.js')
    const game=await boot(window.createSnes9xModule,new Uint8Array(await (await fetch('/cartridge')).arrayBuffer()))
    const pads=new Map([[320,8],[435,32],[465,32],[500,256],[620,32],[695,128],[720,128],[745,128],[770,128],[830,256]])
    for(let n=0;n<=2900;n++) game.step(pads.get(n)||pads.get(n-1)||0,0,n!==2900)
    const r=new Renderer(document.querySelector('#game')), gl=r.gl
    r.widescreen=r.camera.perspective=true
    r.resize(1194,672,true)
    r.draw(game.memory)
    if(r.field.id!==179 || r.shadows.players[0]<0) throw Error('Missing Demo 10 player shadow')
    function count(x,y,w,h,match) {
      const pixels=new Uint8Array(w*h*4)
      gl.readPixels(x,672-y-h,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      let total=0
      for(let i=0;i<pixels.length;i+=4) if(match(pixels[i],pixels[i+1],pixels[i+2])) total++
      return total
    }
    if(count(1080,249,48,60,(r,g,b)=>r>225 && g<190 && b>170)<250)
      throw Error('Kirby disappeared outside the original viewport')
    if(count(342,400,49,19,(r,g,b)=>r>155 && g>75 && b<64)<400)
      throw Error('Clipped lower half of OB')
  })
  await page.close()
})

test('Demo 9 tracks the warp shadow and camera, then occludes the sinking player',async () => {
  const page=await fixturePage()
  await page.route('**/app.js',r=>r.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  await page.evaluate(async inputs=>{
    const {boot,courseFrame}=await import('/console.js')
    const {Renderer}=await import('/renderer.js')
    const {spriteView,courseObjects,cupState}=await import('/sprites.js')
    const {ball}=await import('/terrain.js')
    const game=await boot(window.createSnes9xModule,new Uint8Array(await (await fetch('/cartridge')).arrayBuffer()))
    const m=game.memory, pads=new Map(inputs)
    const r=new Renderer(document.querySelector('#game')),gl=r.gl
    r.resize(768,672)
    r.camera.perspective=true
    const phases=new Map([[2687,null],[2688,0],[2753,.25],[2761,.5],[2769,.75],[2777,1]])
    const warpShadow=new Map([[2821,'entry'],[2831,'hidden'],[2833,'entry'],
      [2835,'hidden'],[2880,'hidden'],[2929,'hidden'],[2931,'exit'],[2950,'exit'],
      [2951,'rolling'],[2969,'rolling'],[2970,'rolling']])
    const samples=[]
    for(let n=0;n<=3546;n++) {
      const warp=n>=2948 && n<=2951
      const vortex=n===2768
      const drop=n===3527 || (n>=3540 && n<=3545)
      game.step(pads.get(n)||pads.get(n-1)||0,0,n<806)
      const rim=n>=3518 && n<=3526
      if(!phases.has(n) && !warp && !warpShadow.has(n) && !drop && !vortex && !rim) continue
      r.draw(m)
      const view=spriteView(m,0,m.displayRam), f=courseFrame(m)
      if(rim) {
        const [u,v]=ball(view.ram)
        if(Math.hypot(r.shadows.players[0]-u,r.shadows.players[1]-v)>.001)
          throw Error('Premature loss of rim shadow at '+n)
      }
      if(drop && n>=3540 && r.shadows.players[0]!==-1) throw Error('Shadow above sinking ball')
      if(vortex) {
        // The spiral is now below the rim. Color just its palette red
        // and look for leakage outside the projected opening.
        const cgram=new Uint8Array(512)
        new Uint16Array(cgram.buffer).fill(31,177,192)
        for(const [yaw,pitch] of [[0,30],[2.4,55],[-1,80]]) {
          const a=pitch*Math.PI/180
          r.camera.transform=()=>({target:[5.5,7.5,2],screen:[128,112],
            rotation:[Math.cos(yaw),Math.sin(yaw),Math.cos(a),Math.sin(a)]})
          r.draw({...m,cgram})
          const pixels=new Uint8Array(192*192*4)
          gl.readPixels(288,240,192,192,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
          let red=0
          for(let i=0;i<192*192;i++) if(pixels[4*i]>160) {
            red++
            const x=i%192-95.5, y=(i/192|0)-95.5
            if(Math.hypot(x,y/Math.sin(a))>31) throw Error('Vortex escaped cup at '+pitch)
          }
          if(pitch===80 && red<20) throw Error('Missing vortex inside cup')
        }
        delete r.camera.transform
      }
      if(phases.has(n)) {
        const cup=cupState(courseObjects(view,f,r.terrain),view.vram)
        if((cup?.[3]??null)!==phases.get(n)) throw Error('Rim reveal at '+n)
        if(cup && (cup[0]!==5.5 || cup[1]!==7.5 || cup[2]!==2)) throw Error('Cup moved')
        if(n===2777) {
          const mesh=r.terrain.buildMesh(r.obstacles.openings,cup)
          let bottom=false
          for(let i=0;i<mesh.length;i+=4) {
            const [x,y,z,material]=mesh.subarray(i,i+4)
            if(material<=-242 && z!==r.terrain.sample(x,y)) throw Error('Raised cup rim')
            if(material===-241 && z<cup[2]) bottom=true
            if(material===0 && Math.hypot(x-cup[0],y-cup[1])<.2) throw Error('Floor across cup')
          }
          if(!bottom) throw Error('Missing shaft bottom')
        }
      }
      if(warp) {
        // The queue on 2950 still describes the entrance even though
        // the current physics task has already finished the warp.
        const [u,v,h]=gl.getUniform(gl.getParameter(gl.CURRENT_PROGRAM),r.u.target)
        if(Math.hypot(u-4.5,v-3.5,h-2)>.01) throw Error('Left warp exit on '+n)
      }
      if(warpShadow.has(n)) {
        const state=warpShadow.get(n)
        const [u,v]=ball(view.ram)
        const expected=state==='hidden' ? [-1,-1,-1] :
          state==='exit' ? [4.5,3.5,2] : [u,v,r.terrain.sample(u,v)]
        if(expected.some((p,i)=>Math.abs(p-r.shadows.players[i])>.0001))
          throw Error('Misplaced warp shadow at '+n)
      }
      if(!drop) continue
      // Isolate the ball and two rings in the actual depth-tested frame.
      const cgram=new Uint8Array(512), colors=new Uint16Array(cgram.buffer)
      colors.fill(31,129,144)
      colors[250]=31<<5
      colors.fill(31<<10,251,255)
      r.draw({...m,cgram})
      const pixels=new Uint8Array(192*192*4)
      gl.readPixels(288,240,192,192,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      const count=[0,0,0]
      for(let j=0;j<pixels.length;j+=4)
        for(let c=0;c<3;c++) if(pixels[j+c]>160) count[c]++
      if(count[1]<300 || count[2]<1200) throw Error('Missing ring at '+n)
      // The lip hides more pixels on each tick. Measure the remaining
      // sprite's peak brightness independently from its visible area.
      let peak=0
      for(let j=0;j<pixels.length;j+=4) peak=Math.max(peak,pixels[j])
      samples.push({area:count[0],peak})
      if(gl.getError()) throw Error('WebGL error on '+n)
    }
    const [above,inside]=samples
    if(above.area<1200 || inside.area<100 || inside.area>=above.area*.8)
      throw Error('Cup occlusion '+[above.area,inside.area])
    const fade=samples.slice(1).map(s=>s.peak)
    if(fade[0]<245 || fade.some((p,i)=>i>0 && p>=fade[i-1]) ||
        fade[4]<49 || fade[4]>53 || fade[5]!==0) throw Error('Cup fade brightness '+fade)
  },demo9Inputs)
  await page.close()
})

test('Demo 9 flip, sliding HUD, tree roots and shadows stay aligned during orbit',async () => {
  const page=await fixturePage()
  await page.route('**/app.js',route=>route.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  await page.evaluate(async inputs=>{
    const {boot,courseFrame}=await import('/console.js')
    const {Renderer}=await import('/renderer.js')
    const {billboards,spriteView}=await import('/sprites.js')
    const game=await boot(window.createSnes9xModule,new Uint8Array(await (await fetch('/cartridge')).arrayBuffer()))
    const m=game.memory, pads=new Map(inputs)
    const r=new Renderer(document.querySelector('#game')),gl=r.gl
    r.resize(768,672)
    r.camera.perspective=true
    r.camera.move(141,0)
    for(let n=0;n<=3250;n++) {
      game.step(pads.get(n)||pads.get(n-1)||0,0,n<1868 || (n>1912 && n<3250))
      if(n>=1871 && n<=1892) {
        if(!r.terrain) r.draw(m)
        const view=spriteView(m,141,m.displayRam)
        const pose=view.items.find(o=>o.layout===0x9603 || o.layout===0x9533)
        const pieces=billboards(view,courseFrame(m),r.terrain,true)
        const i=pieces.findIndex((v,j)=>j%8===6 && v===0x31c0)-6
        if(i<0 || pieces[i]!==2.5 || pieces[i+1]!==3.5 || pieces[i+2]!==2+(152-pose.y)/16)
          throw Error('Flip left the tee at '+n)
      }
      if(n>=1909 && n<=1912) {
        r.draw(m)
        // Each visible column of the bar must match the console, even
        // while its other end is still hidden behind the spin control.
        const width=[4,8,12,15][n-1909]
        const pixels=new Uint8Array(width*48*9*4)
        gl.readPixels(152*3,20*3,width*3,48*3,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
        for(let x=1;x<width*3;x+=3) for(let y=1;y<144;y+=3) {
          const j=4*(256*(203-Math.floor(y/3))+152+Math.floor(x/3))
          for(let c=0;c<3;c++) if(pixels[4*(width*3*y+x)+c]!==m.frame[j+c])
            throw Error('Power bar mismatch at '+[n,x,y])
        }
        if(n===1912) {
          // At full extension the panels overlap at x=151. Check the
          // subpixels where separate xBRZ passes used to round the seam.
          const seam=new Uint8Array(9*3*4)
          for(const y of [157,202]) {
            gl.readPixels(150*3,(223-y)*3,9,3,gl.RGBA,gl.UNSIGNED_BYTE,seam)
            const src=(y*256+151)*4
            if(seam.some((v,i)=>i%4!==3 && v!==m.frame[src+i%4]))
              throw Error('Notch in the power meter border at '+y)
          }
        }
      }
    }
    const cgram=new Uint8Array(512), colors=new Uint16Array(cgram.buffer)
    const transform=r.camera.transform.bind(r.camera)
    function focus(target) {
      r.camera.transform=(...args)=>({...transform(...args),target,screen:[128,112]})
    }
    r.camera.reset()
    r.camera.perspective=false
    focus([8.5,3.5,2])
    colors[115]=colors[120]=31
    colors.fill(31<<5,226,229)
    // The same bark pixels must survive shallow and steep views while
    // more of the separate shadow is exposed from above.
    const counts=[]
    for(const pitch of [12,76]) {
      r.camera.pitch=pitch
      r.camera.yaw=90
      r.draw({...m,cgram})
      const pixels=new Uint8Array(84*180*4)
      gl.readPixels(342,294,84,180,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      let red=0,green=0
      for(let i=0;i<pixels.length;i+=4) {
        if(Math.abs(pixels[i]-56)<=1) red++
        if(pixels[i+1]>128) green++
      }
      counts.push([red,green])
    }
    // Subpixel placement changes coverage at the antialiased outline.
    if(counts[0][1]<500 || Math.abs(counts[0][1]-counts[1][1])>5 || counts[1][0]<counts[0][0]+500)
      throw Error('Tree clipping or shadow mismatch '+counts)

    // At 3x resolution and 2x zoom, the sand's 2/48 step projects to
    // four pixels of vertical drop. Belts drop six and turf stays flush.
    // On a solid red receiver 78% black leaves 56 red, even when
    // every source sprite palette is also red.
    colors.fill(31)
    r.characters.draw=()=>{}
    r.camera.reset()
    r.camera.move(45,0,2)
    // Place the guide dot between chevrons to measure the turf itself.
    for(const [x,y,dot] of [[8.5,9.5],[8.5,9.75,true]]) {
      const center=[x,y,2]
      focus(center)
      if(dot) r.shadows.update=()=>{
        r.shadows.players.fill(-1)
        r.shadows.cells.fill(0)
        r.shadows.cells.set([0,0,0,1],4*(9*r.field.width+8))
        r.shadows.cells.set([...center,2.75],4*2048)
      }
      let reference
      for(const [type,drop] of [[0,0],[4,4],[0x30,6],[0x11,0]]) {
        const ram=m.ram.slice(), displayRam=m.displayRam.slice()
        const index=0x8390+9*r.field.width+8
        ram[index]=displayRam[index]=type
        const data=new DataView(displayRam.buffer)
        data.setUint16(0xd8aa,32768,true)
        data.setUint16(0xd8ae,8,true)
        data.setUint16(0xd8b2,32768,true)
        data.setUint16(0xd8b6,9,true)
        r.terrain=null
        r.draw({...m,ram,displayRam,cgram,glows:null})
        const pixels=new Uint8Array(96*64*4)
        gl.readPixels(336,304,96,64,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
        if(Math.abs(pixels[4*(32*96+48)]-56)>1) throw Error('Missing translucent shadow')
        const offset=dot ? 0 : drop*96*4 // readPixels starts at the bottom
        if(reference) for(let j=0;j<pixels.length;j+=4)
          if(Math.abs((reference[j+offset]??255)-pixels[j])>8) throw Error('Recess shadow '+[type,x,j,reference[j+offset],pixels[j]])
        reference??=pixels
      }
    }
    // A trajectory shadow inside an enemy shadow must not increase
    // opacity. Change both sprite inks and compare their shared center.
    colors[177]=31<<5
    colors[129]=31<<10
    focus([8.5,9.5,2])
    r.shadows.update=()=>{
      r.shadows.players.fill(-1)
      r.shadows.cells.fill(0)
      r.shadows.cells.set([2,8,0,1],4*(9*r.field.width+8))
      r.shadows.cells.set([8.5,9.5,2,2.75],4*2048)
    }
    r.terrain=null
    r.draw({...m,cgram})
    const overlap=new Uint8Array(4)
    gl.readPixels(384,336,1,1,gl.RGBA,gl.UNSIGNED_BYTE,overlap)
    if(Math.abs(overlap[0]-56)>1 || overlap[1] || overlap[2]) throw Error('Overlapping shadows blended twice or tinted '+overlap)
    if(gl.getError()) throw Error('WebGL error')
  },demo9Inputs)
  await page.close()
})

test('Demo 9 keeps sprites during queue clears and displays timed HD effects',async () => {
  const page=await fixturePage()
  await page.route('**/app.js',r=>r.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  await page.evaluate(async inputs=>{
    const {boot,courseFrame}=await import('/console.js')
    const {Renderer}=await import('/renderer.js')
    const {spriteView,teeVisible,billboards}=await import('/sprites.js')
    const {ball,Terrain}=await import('/terrain.js')
    const {railFlashes}=await import('/rails.js')
    const game=await boot(window.createSnes9xModule,new Uint8Array(await (await fetch('/cartridge')).arrayBuffer()))
    const m=game.memory, pads=new Map(inputs)
    const r=new Renderer(document.querySelector('#game')),gl=r.gl
    r.resize(768,672)
    r.camera.perspective=true
    const phases=new Set(), widths=[]
    let spikeTerrain
    for (let n=0;n<=3255;n++) {
      game.step(pads.get(n)||pads.get(n-1)||0,0,n!==2324)
      if (n<812) continue
      const view=spriteView(m,0,m.displayRam)
      if (!view.items.length) throw Error('Empty draw list at '+n)
      if ((n===826 || n>=3250) && !view.items.some(o=>o.layout===0x9092))
        throw Error('Lost portrait at '+n)
      if (teeVisible(view)!==(n>=940)) throw Error('Tee out of sync at '+n)
      if (n===935 && !view.items.some(o=>o.layout===0x9603)) throw Error('Landing pose mismatch')
      if (n>=2298 && n<=2301) {
        // Both frames of the spike spark sit four pixels right and
        // twelve above Kirby's pivot, even when looking across the pit.
        const field=courseFrame(m)
        spikeTerrain??=new Terrain(m,field)
        const pivot=ball(view.ram).map(Math.fround)
        for (const hd of [false,true]) {
          const pieces=billboards(view,field,spikeTerrain,hd)
          const corners=new Set()
          for (let i=0;i<pieces.length;i+=8) {
            if ((pieces[i+6]&0x3fff)!==(n<2300 ? 0x3441 : 0x3440)) continue
            if (pieces[i+3]!==0 || pivot.some((v,j)=>pieces[i+j]!==v))
              throw Error('Spike spark detached from Kirby at '+n)
            const dx=pieces[i+4]-4, dy=pieces[i+5]+12
            if ((dx!==-8 && dx!==0) || (dy!==-8 && dy!==0))
              throw Error('Incorrect spike spark offset at '+n)
            corners.add(dx+','+dy)
          }
          if (corners.size!==4) throw Error('Missing spike spark tiles at '+n)
        }
      }
      if(n>=2540 && n<=2656) {
        // The tree leaves and re-enters the native queue while a camera
        // behind Kirby can see it across the vent the entire time.
        const queued=view.items.some(o=>o.layout===0xcd2c)
        if(n===2649 && queued || n===2652 && !queued) throw Error('Expected tree queue boundary')
        for(const hd of [false,true]) {
          const pieces=billboards(view,courseFrame(m),r.terrain,hd)
          let roots=0
          for(let i=0;i<pieces.length;i+=8) {
            if(pieces[i+3]!==-3) continue
            if(pieces[i]!==8.5 || pieces[i+1]!==3.5 || pieces[i+2]!==2)
              throw Error('Tree moved at '+n)
            if((pieces[i+6]&0x3fff)===0x3d2c) roots++
          }
          if(roots!==2) throw Error('Expected one pair of tree roots at '+n+', got '+roots)
        }
      }
      if (n===2324) {
        // Look straight down. Every spike and the bed below must receive
        // the same footprint, including points deeper than its radius.
        const {players}=r.shadows
        const cgram=new Uint8Array(512)
        new Uint16Array(cgram.buffer).fill(31)
        const transform=r.camera.transform.bind(r.camera)
        r.camera.transform=(...args)=>({...transform(...args),target:players.subarray(0,3),
          screen:[128,112],rotation:[1,0,0,1]})
        r.characters.draw=()=>{} // keep the player from obscuring its shadow
        r.camera.perspective=false
        r.draw({...m,cgram,glows:null})
        const pixels=new Uint8Array(48*48*4)
        gl.readPixels(360,312,48,48,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
        for(let y=0;y<48;y++) for(let x=0;x<48;x++) {
          const d=Math.hypot(x-23.5,y-23.5), red=pixels[4*(48*y+x)]
          if((d<19 && Math.abs(red-56)>1) || (d>23 && red!==255)) throw Error('Spike shadow at '+[x,y,red])
        }
        // Look through the gap between the two middle rows. The wall
        // must stay clear until the disc actually crosses the bevel.
        const lip=Math.floor(players[0])+1/24, v=Math.floor(players[1])+.5, h=players[2]
        const s=Math.SQRT1_2
        r.camera.zoom=3
        r.camera.transform=()=>({target:[lip,v,h-.25],screen:[128,112],rotation:[s,s,s,s]})
        const update=r.shadows.update
        for(const [offset,expected] of [[-.01,255],[.01,56]]) {
          r.shadows.update=()=>{
            players.set([lip-7/(32*Math.SQRT2)+offset,v,h])
            r.shadows.cells.fill(0)
          }
          r.draw({...m,cgram,glows:null})
          for(const y of [320,336,352]) {
            gl.readPixels(384,y,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
            if(Math.abs(pixels[0]-expected)>1) throw Error('Detached spike wall shadow '+[offset,y,pixels[0]])
          }
        }
        r.shadows.update=update
        r.camera.transform=transform
        r.camera.zoom=1
      }
      if (n>=3105 && n<=3119) {
        const vertices=railFlashes(view,courseFrame(m),r.railLines)
        if(!vertices) continue
        const material=Math.trunc(vertices[3])
        if(!phases.has(material)) {
          // A matched impact must already be gone when the atlas is
          // packed, or a second camera-facing flash crosses the tube.
          const expected=billboards(view,courseFrame(m),r.terrain,true)
          const pack=r.art.pack
          let count
          r.art.pack=function(pieces,...args) {
            count=pieces.length
            return pack.call(this,pieces,...args)
          }
          r.draw(m)
          r.art.pack=pack
          if(count!==expected.length || !r.flashes.count) throw Error('Duplicated or missing rail impact at '+n)
        }
        phases.add(material)
        // The bounce is three quarters along the center tile. The
        // expanding glow crosses the seam and stays put as Kirby leaves.
        let lo=Infinity,hi=-Infinity
        for(let i=0;i<vertices.length;i+=4) {
          if(Math.abs(vertices[i]-7.5)>.045) throw Error('Bounce left its rail')
          lo=Math.min(lo,vertices[i+1])
          hi=Math.max(hi,vertices[i+1])
        }
        if(Math.abs((lo+hi)/2-4.7511444091796875)>.00001) throw Error('Shifted rail hit at '+n)
        widths.push(hi-lo)
        if(n===3111 && hi<5.29) throw Error('Flash stopped at the tile seam')
      }
      if(n>=3251 && n<=3253 && ![0x9533,0xcd2c,0xd374].every(k=>view.items.some(o=>o.layout===k)))
        throw Error('Player, tree or cup missing during queue rebuild')
    }
    if(phases.size!==4 || widths.length!==14) throw Error('Incomplete rail impact')
    for(let i=1;i<widths.length;i++) {
      if(i<=5 ? widths[i]<=widths[i-1] : widths[i]>=widths[i-1])
        throw Error('Rail glow stalled or reversed at tick '+i)
    }
  },demo9Inputs)
  await page.close()
})

test('Demo 9 keeps native artwork and gives HD obstacles depth and smooth edges',async () => {
  const page=await fixturePage()
  await page.route('**/app.js',route=>route.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  const result=await page.evaluate(async()=>{
    const {boot}=await import('/console.js')
    const {Renderer}=await import('/renderer.js')
    const {introInput}=await import('/launch.js')
    const game=await boot(window.createSnes9xModule,new Uint8Array(await (await fetch('/cartridge')).arrayBuffer()))
    const m=game.memory
    for(let i=0;i<=3100;i++) {
      if(i===2660) {
        m.ram[0x6a5a]=178>>3
        m.ram[0x6a5e]=178&7
      }
      game.step(introInput(i),0,i!==3100)
    }
    const r=new Renderer(document.getElementById('game')), gl=r.gl
    const before=m.ram.slice()
    function capture(memory) {
      r.draw(memory)
      const w=gl.drawingBufferWidth, h=gl.drawingBufferHeight
      const data=new Uint8Array(w*h*4)
      gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,data)
      if(gl.getError()) throw Error('WebGL error on Demo 9')
      return data
    }
    const native=capture(m)
    // Tee, warp, rotating pad, spikes, directional grass. Check the source
    // framebuffer directly, including the pad that reuses checker ink.
    for(const [cx,cy,w,h] of [[40,155,27,14],[104,187,22,10],[168,219,17,5],[232,59,23,12],[168,155,18,7]]) {
      for(let y=cy-h;y<cy+h;y++) for(let x=cx-w;x<cx+w;x++) {
        const i=4*(256*y+x), j=4*(256*(223-y)+x)
        for(let c=0;c<3;c++) if(m.frame[i+c]!==native[j+c])
          throw Error('Native artwork changed at '+[x,y])
      }
    }
    r.resize(768,672)
    // Isolate the panel fill, white lettering and amber tips. Their
    // shadows and anti-aliased boundary pixels have fractional channels.
    const colors=new Uint8Array(512)
    colors[2*111]=31
    colors[2*100+1]=124
    colors[2*104]=224
    colors[2*104+1]=3
    colors[2*113]=31 // red floor of the spike pit
    colors[2*199]=31 // tee ring
    colors[2*196+1]=124 // tee border
    colors[2*207]=224
    colors[2*207+1]=3
    const hd=capture({...m,cgram:colors})
    // Map all 32 x 5 cartridge pixel centers into the resized label.
    // Five-pixel corners, two borders and a pixel of side clearance.
    const labelScale=(24-Math.SQRT2-5-1-1)/16
    // The blue faces and their one-pixel shadows must cover the red plate.
    for(let y=0;y<5;y++) for(let x=0;x<32;x++) {
      const white=m.frame[4*(256*(184+y)+88+x)]===255
      const col=Math.floor(3*(104+(x-15.5)*labelScale)), row=3*(184+y)+1
      const p=4*(768*(671-row)+col)
      if(white ? hd[p+2]<127 : hd[p+2]>128) throw Error('WARP lettering at '+[x,y])
      if(white && hd[p-4*768*3]>128) throw Error('Gap under WARP letter at '+[x,y])
    }
    const edges=[0,0,0],solid=[0,0,0]
    for(let y=175*3;y<199*3;y++) for(let x=78*3;x<130*3;x++) {
      for(let c=0;c<3;c++) {
        const v=hd[4*(768*(671-y)+x)+c]
        if(v===255) solid[c]++
        else if(v>0) edges[c]++
      }
    }
    // The recessed bed must actually be visible through the floor.
    let bed=0
    for(let y=47*3;y<71*3;y++) for(let x=209*3;x<255*3;x++)
      if(hd[4*(768*(671-y)+x)]===255) bed++
    if(bed<20) throw Error('Spike pit covered by the floor')
    // On the unobstructed lower half of the tee, the original OBJ
    // must not cover the HD ring or its anti-aliased border.
    const teeEdges=[0,0,0]
    for(let y=160*3;y<170*3;y++) for(let x=23*3;x<57*3;x++) {
      const p=4*(768*(671-y)+x)
      for(let c=0;c<3;c++) if(hd[p+c]>0 && hd[p+c]<255) teeEdges[c]++
    }
    if(teeEdges.some(n=>n<5)) throw Error('HD tee edges missing '+teeEdges)
    const verts=r.obstacles.vertices
    let pit=0, warp=0, lettering=0, shadow=0, pointer=0, stripedArea=0
    for(let i=0;i<verts.length;i+=4) {
      const x=verts[i],y=verts[i+1],z=verts[i+2]
      // Include the full pointer extending into the flat next cell.
      if(Math.abs(x-4.5)<.55 && Math.abs(y-3.5)<.55) {
        warp++
        const ink=verts[i+3]&255, layer=verts[i+3]>>8
        const height=z-r.terrain.sample(x,y)
        if(ink===100) {
          if(height<=0 || height>=1/16) throw Error('Warp letter height')
          lettering++
        } else if(ink!==101 || layer!==11) {
          if(height!==0) throw Error('Warp plate floats above the floor')
          if(layer===10 && (ink===137 || ink===138)) shadow++
          if(ink===110) pointer++
          if(ink===107 && i%12===0) {
            // One cell projects to a 64 x 32 diamond. Measure the
            // full stripe triangle in native pixels.
            stripedArea+=512*Math.abs((verts[i+4]-x)*(verts[i+9]-y)-
              (verts[i+5]-y)*(verts[i+8]-x))
          }
        }
      }
      if(x>2 && x<3 && y>9 && y<10) {
        const floor=r.terrain.sample(x,y)
        if(z>floor+1.5/16) throw Error('Spike tip exceeds 1.5 pixels above the rim')
        if(floor-z===7.5/16) pit++
      }
    }
    if(!lettering || !shadow || pointer!==3) throw Error('Missing lettering, shadow or tip')
    // With equal corners and a flush landing the 90° inner triangle
    // has a projected altitude of half its base at the home camera.
    const stripeBase=2*(24-Math.SQRT2-5)-24-2
    if(Math.abs(stripedArea-stripeBase**2/4)>.001) throw Error('Unexpected pointer area '+stripedArea)
    if(!r.obstacles.openings.has(7*r.field.width+8)) throw Error('Vent floor was not cut')
    const vent=new Set()
    for(let i=0;i<verts.length;i+=4) {
      const x=verts[i],y=verts[i+1],z=verts[i+2]
      if(x<8 || x>9 || y<7 || y>8) continue
      const ink=verts[i+3]&255, layer=verts[i+3]>>8
      if(ink===100 || ink===102 || ink===106 || (ink===139 && layer===2)) {
        const depth=ink===100 || ink===102 ? 0 : 1/16
        if(r.terrain.sample(x,y)-z!==depth) throw Error('Vent height for ink '+ink)
        vent.add(ink)
      }
    }
    if(vent.size!==4) throw Error('Missing grille, lip, shadow or vent bed')
    // Sample the four chevrons at native pixel centers. The white stripes
    // match the cartridge and the light bevel is darker than the grass.
    const chevrons=capture(m)
    const sample=(x,y,c=0)=>chevrons[4*(768*(671-(3*y+1))+3*x+1)+c]
    let white=0
    for(const [cx,cy] of [[168,147],[152,155],[184,155],[168,163]]) {
      for(let y=cy-4;y<cy+3;y++) for(let x=cx-7;x<cx+5;x++) {
        const cap=sample(x,y)===255
        if(cap!==(m.frame[4*(256*y+x)]===255)) throw Error('White chevron mismatch at '+[x,y])
        if(cap) white++
      }
      for(let c=0;c<3;c++) {
        const dark=r.colors[99*4+c], grass=r.colors[98*4+c]
        // Sample across the vertical arm, where camera tilt leaves
        // the full width of both slopes visible.
        const light=sample(cx+4,cy-2,c)
        if(sample(cx+1,cy-2,c)!==dark || Math.abs(light-(.75*grass+.25*dark))>1)
          throw Error('Wrong green bevel colors')
      }
    }
    if(white!==72) throw Error('Missing chevron pixels')
    // Compare the rotating section against a plain checker. Its aligned
    // phase must be indistinguishable in both lighting modes.
    r.camera.panY=-100
    for(const live of [false,true]) {
      r.lighting=live
      const turned=capture({...m,spinnerTick:0})
      const flush=capture({...m,spinnerTick:20})
      let diff=0
      const at=(x,y)=>4*(768*(671-3*y)+3*x)
      for(let y=111;y<127;y++) for(let x=150;x<186;x++) {
        const j=at(x,y)
        if(flush[j]!==turned[j]) diff++
      }
      if(diff<40) throw Error('Missing rotating checker')
      // The centers of both the dark and light patches must be lit
      // exactly like the same colors of the surrounding course.
      for(const [x,y] of [[168,119],[181,119]]) {
        for(let c=0;c<3;c++) {
          const value=turned[at(x,y)+c]
          const ref=flush[at(x===168?168:181,x===168?119:115)+c]
          if(value!==ref) throw Error('Rotating checker shading mismatch '+[live,x,c,value,ref])
        }
      }
    }
    r.lighting=false
    r.camera.reset()
    r.camera.move(139,11,.85)
    r.camera.perspective=true
    capture({...m,cgram:colors})
    // Check coplanar depth order even at near-orthographic lens settings.
    // Draw the red tee ring before its green test backing. A depth tie
    // would let the second triangle win.
    gl.enable(gl.DEPTH_TEST)
    gl.uniform1i(r.u.pass,5)
    gl.uniform4f(r.u.rotation,1,0,0,1)
    gl.uniform3f(r.u.target,0,0,0)
    gl.uniform2f(r.u.screen,128,112)
    const layers=[199+3*256,207+2*256]
    r.obstacleMesh.upload(new Float32Array(layers.flatMap(ink=>[
      -16,0,0,ink, 0,16,0,ink, 16,-8,0,ink
    ])))
    const {FOCAL_LENGTH}=await import('/terrain.js')
    for(const distance of [FOCAL_LENGTH,512,4000,51000]) {
      gl.clear(gl.DEPTH_BUFFER_BIT)
      gl.uniform1f(r.u.zoom,FOCAL_LENGTH/distance)
      r.obstacleMesh.draw()
      const pixel=new Uint8Array(4)
      gl.readPixels(384,336,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
      if(pixel[0]!==255 || pixel[1]!==0) throw Error('Coplanar layers tied at '+distance)
    }
    // The WARP exit, pointer and boost share ink 109. Only the plate
    // should show an intermediate color when that ink changes.
    const rows=r.paletteRows.slice()
    rows.set([255,0,0,255],109*4)
    rows.set([0,255,0,255],1024+109*4)
    r.palette(rows)
    gl.uniform1f(r.u.zoom,1)
    for(const [ink,channel] of [[136,0],[109,1]]) {
      gl.clear(gl.DEPTH_BUFFER_BIT)
      r.obstacleMesh.upload(new Float32Array([-1,0,0,ink, 0,1,0,ink, 1,-1,0,ink]))
      r.obstacleMesh.draw()
      const pixel=new Uint8Array(4)
      gl.readPixels(384,336,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
      if(pixel[channel]!==255 || pixel[1-channel]!==0) throw Error('Wrong WARP palette for '+ink)
    }
    r.obstacleMesh.upload(verts)
    r.camera.reset()
    r.camera.perspective=false
    r.resize(256,224)
    if(!capture(m).every((v,i)=>native[i]===v)) throw Error('Native restore failed')
    if(!before.every((v,i)=>m.ram[i]===v)) throw Error('HD changed game memory')
    const phases=new Set()
    // Even when skipping video the disc advances 2.25 degrees per tick.
    // Redrawing the same frame must not advance it a second time.
    const start=m.spinnerTick
    for(let i=0;i<48;i++) {
      if(m.spinnerTick!==(start+i)%40) throw Error('Uneven floor rotation at tick '+i)
      const change=r.obstacles.update(m)
      if(change) phases.add(change.join(','))
      if(r.obstacles.update(m)) throw Error('Floor moved on redraw')
      game.step(0,0,true)
    }
    return {map:r.field.id,edges,solid,warp,pit,phases:phases.size}
  })
  assert.equal(result.map,178)
  assert.ok(result.edges.every(n=>n>25) && result.solid.every(n=>n>100),JSON.stringify(result))
  assert.ok(result.warp>100 && result.pit>=16)
  assert.equal(result.phases,40)
  await page.close()
})

test('title demo 4 shows the entire falling flash before the cup opens',async()=>{
  const page=await fixturePage()
  await page.route('**/app.js',r=>r.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  await page.evaluate(async()=>{
    const {boot}=await import('/console.js')
    const {Renderer}=await import('/renderer.js')
    const game=await boot(window.createSnes9xModule,new Uint8Array(await (await fetch('/cartridge')).arrayBuffer()))
    const r=new Renderer(document.getElementById('game')),gl=r.gl
    r.resize(768,672)
    r.camera.perspective=true
    const cgram=new Uint8Array(512),pixels=new Uint8Array(120*120*4)
    new Uint16Array(cgram.buffer).fill(31,161,176)
    function area() {
      r.draw({...game.memory,cgram})
      gl.readPixels(324,276,120,120,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      let red=0
      for(let j=0;j<pixels.length;j+=4) if(pixels[j]>128) red++
      return red
    }
    for(let n=0;n<=14852;n++) {
      game.step(0,0,n<14847)
      if(n<14847) continue
      for(const pitch of [30,58]) {
        r.camera.pitch=pitch
        r.lighting=pitch===58
        const actual=area()
        // Compare with the identical sprite over empty scene depth.
        const end=r.occlusion.end
        r.occlusion.end=()=>{ gl.clear(gl.DEPTH_BUFFER_BIT); end() }
        const complete=area()
        r.occlusion.end=end
        if(complete<500 || actual!==complete)
          throw Error('Flash clipped '+[n,pitch,actual,complete])
      }
    }
  })
  await page.close()
})

test('a wall next to a sprite preserves its silhouette and still occludes from behind',async()=>{
  const page=await fixturePage()
  await page.route('**/app.js',r=>r.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  await page.evaluate(async()=>{
    const {boot}=await import('/console.js')
    const {introInput}=await import('/launch.js')
    const {Renderer}=await import('/renderer.js')
    const game=await boot(window.createSnes9xModule,new Uint8Array(await (await fetch('/cartridge')).arrayBuffer()))
    for(let i=0;i<=3100;i++) game.step(introInput(i),0,i!==3100)
    const m=game.memory,r=new Renderer(document.getElementById('game')),gl=r.gl
    r.resize(768,672)
    const view={...m,cgram:new Uint8Array(512),displayRam:m.displayRam.slice()}
    // Isolate the player at an eighth of a cell from the face of a cliff.
    new Uint16Array(view.cgram.buffer).fill(31,130,144)
    new DataView(view.displayRam.buffer).setUint16(0xd8aa,8192,true)
    const pixels=new Uint8Array(72*84*4)
    function silhouette(yaw,wall) {
      r.camera.yaw=yaw
      r.cutGround.upload(wall)
      r.ground.upload(wall)
      r.draw(view)
      gl.readPixels(348,324,72,84,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      let area=0
      for(let i=0;i<pixels.length;i+=4) if(pixels[i]>128) area++
      return area
    }
    r.draw(view)
    const transform=r.camera.transform.bind(r.camera)
    r.camera.transform=(...args)=>({...transform(...args),screen:[128,112]})
    // Leave the sprite queue and its depth test intact. Substitute a
    // single vertical face so the background cannot hide a failure.
    const wall=new Float32Array([6,0,0,6, 6,7,0,6, 6,7,6,6, 6,7,6,6, 6,0,6,6, 6,0,0,6])
    for(const perspective of [true,false]) {
      r.camera.perspective=perspective
      for(const yaw of [-37,127]) {
        const reference=silhouette(yaw,new Float32Array())
        const visible=silhouette(yaw,wall)
        const hidden=silhouette(225,wall)
        if(reference<500 || visible!==reference || hidden!==0)
          throw Error('Cliff occlusion '+[perspective,yaw,reference,visible,hidden])
      }
    }
    // The pivot has passed the end of the wall, but is still just
    // behind its infinite plane. Neither half should be sliced off.
    const data=new DataView(view.displayRam.buffer)
    data.setUint16(0xd8ae,5,true)
    data.setUint16(0xd8b6,4,true)
    data.setUint16(0xd8b2,62000,true)
    const corner=wall.map((v,i)=>i%4===1 && v===0 ? 5 : v)
    for(const x of [62000,63500,65000]) {
      data.setUint16(0xd8aa,x,true)
      const reference=silhouette(0,new Float32Array())
      const seen=silhouette(0,corner)
      if (reference<500 || seen!==reference) throw Error('Corner occlusion '+[x,reference,seen])
    }
    if(gl.getError()) throw Error('WebGL error')
  })
  await page.close()
})

test('HD pool refracts the checker and follows both water switch fades',async () => {
  const page=await fixturePage()
  await page.route('**/app.js',route=>route.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  await page.evaluate(async()=>{
    const {boot}=await import('/console.js')
    const {introInput}=await import('/launch.js')
    const {waterCoverage}=await import('/obstacles.js')
    const {Renderer}=await import('/renderer.js')
    const rom=new Uint8Array(await (await fetch('/cartridge')).arrayBuffer())
    const r=new Renderer(document.querySelector('#game')), gl=r.gl
    r.resize(768,672)
    const transform=r.camera.transform.bind(r.camera)
    // Both tee shots roll straight over the switch. Keep the same
    // submerged checker centered while the cartridge pans to the pool.
    for(const [id,start,target] of [[7,3427,[3.5,14.5,5]],[23,3515,[7.5,2.5,4]]]) {
      const game=await boot(window.createSnes9xModule,rom), m=game.memory
      const fill=id===23
      const width=fill ? 24 : 48
      r.lighting=r.camera.perspective=fill
      if(fill) r.camera.move(133,18)
      r.camera.transform=(...args)=>({...transform(...args),target,screen:[128,112]})
      const colors=[]
      let trough
      for(let n=0;n<=start+64;n++) {
        if(n===2660) {
          m.ram[0x6a5a]=id>>3
          m.ram[0x6a5e]=id&7
        }
        let pad=introInput(n)
        if([3110,3111,3150,3151].includes(n)) pad=1024
        if([3210,3211,3320,3321,3371,3372].includes(n)) pad=256
        // Sample a complete cycle, including both sides of a turnaround.
        const cycle=!fill && n>=3388 && n<=3420 && (n%4===0 || Math.abs(n-3404)===1)
        const draw=cycle || (n>=start && (n-start)%16===0)
        game.step(pad,0,!draw)
        if(n>=start && waterCoverage(m.vram)!==(fill ? n-start : start+64-n)/64)
          throw Error('Water coverage on map '+id+' at '+n)
        if(!draw) continue
        r.draw(m)
        if(cycle) {
          const wave=gl.getUniform(gl.getParameter(gl.CURRENT_PROGRAM),r.u.water)[1]
          const expected=Math.cos((n-3388)*2*Math.PI/32)
          if(Math.abs(wave-expected)>1e-6) throw Error('Ripple timing at '+n)
          if(n!==3404 && n!==3420) continue
          const pixels=new Uint8Array(96*48*4)
          gl.readPixels(384,336,96,48,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
          // One complete 32x16 repeat at 3x. Refraction moves the edges
          // but neither checker color should gain area at either extreme.
          let red=0
          for(let i=0;i<pixels.length;i+=4) red+=pixels[i]
          const half=(r.colors[67*4]+r.colors[71*4])/2
          if(Math.abs(red/(96*48)-half)>.5) throw Error('Unequal submerged checks')
          if(!trough) trough=pixels
          else {
            let moved=0
            for(let i=0;i<pixels.length;i+=4) if(Math.abs(trough[i]-pixels[i])>50) moved++
            if(moved<100) throw Error('Missing pool refraction')
            // Aim at a dark check on each bank and the flat bed. The
            // same water material should respond to all three normals.
            const original=r.camera.transform
            r.lighting=true
            const green=(x,z)=>{
              r.camera.transform=(...args)=>({...original(...args),target:[x,14.5,z]})
              r.draw(m)
              const pixel=new Uint8Array(4)
              gl.readPixels(384,336,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
              return pixel[1]
            }
            const bed=green(3.5,5)
            if(green(2.5,5.5)>=bed-10 || green(5.5,5.5)<=bed+10)
              throw Error('Underwater bank lighting')
            r.camera.transform=original
            r.lighting=false
          }
        } else {
          // Span two former tile widths within a single check at 3x.
          const pixels=new Uint8Array(width*18*4)
          gl.readPixels(384-width/2,327,width,18,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
          colors.push(pixels)
        }
      }
      if(fill) colors.reverse()
      if(!fill && colors[0][0]!==r.colors[67*4]) throw Error('Original water color')
      for(let i=1;i<4;i++) {
        let wet=0, differences=0, adjacent=0
        for(let p=0;p<colors[i].length;p+=4) {
          if(colors[i][p]===colors[0][p]) {
            wet++
            if(colors[i-1][p]!==colors[0][p]) throw Error('Water pixel flickered')
          } else if(colors[i][p]!==colors[4][p]) throw Error('Blended water pixel')
          // The sample starts at an even column and odd row (327).
          const x=p/4%width, y=Math.floor(p/4/width)
          if(x%2 && colors[i][p]!==colors[i][p-4]) throw Error('Split water block horizontally')
          if(y>0 && y%2===0 && colors[i][p]!==colors[i][p-width*4]) throw Error('Split water block vertically')
          if(x>0 && colors[i][p]!==colors[i][p-4]) adjacent++
          if(!fill && (p/4)%48<24 && colors[i][p]!==colors[i][p+24*4]) differences++
        }
        if(adjacent<width*2) throw Error('Water dissolve grouped display pixels')
        if(!fill && differences<72) throw Error('Water dissolve repeats every eight pixels')
        if(Math.abs(wet/(colors[i].length/4)-(4-i)/4)>.16)
          throw Error('Water dissolve on map '+id+' at step '+i+': '+wet)
      }
      if(Math.abs(colors[0][0]-colors[4][0])<20) throw Error('Missing switch change')
    }
  })
  await page.close()
})

test('HD pool waves move the submerged player and shadow on a stationary frame',async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  await page.route('**/app.js',route=>route.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  await page.evaluate(async()=>{
    const {boot}=await import('/console.js')
    const {introInput}=await import('/launch.js')
    const {Renderer}=await import('/renderer.js')
    const {ball}=await import('/terrain.js')
    const game=await boot(createSnes9xModule,new Uint8Array(await (await fetch('/cartridge')).arrayBuffer()))
    const m=game.memory,r=new Renderer(document.createElement('canvas')),gl=r.gl
    r.resize(768,672,true)
    for(let n=0;n<=3720;n++) {
      if(n===2660) { m.ram[0x6a5a]=2; m.ram[0x6a5e]=6 }
      let pad=introInput(n)
      if([3110,3111,3150,3151].includes(n)) pad=1024
      if([3210,3211,3320,3321,3371,3372].includes(n)) pad=256
      game.step(pad,0,n!==3720)
    }
    const target=ball(m.displayRam), transform=r.camera.transform.bind(r.camera)
    r.camera.transform=(...args)=>({...transform(...args),target,screen:[128,112],zoom:3})
    // White sprites over a solid red pool isolate the silhouette from
    // checker motion. Hide the sprites to measure the shadow alone.
    const cgram=new Uint8Array(512)
    new Uint16Array(cgram.buffer).fill(31)
    new Uint16Array(cgram.buffer).fill(32767,128)
    const dry=m.vram.slice()
    dry.fill(0,0x18f*32,0x190*32)
    function capture(wave,vram) {
      r.draw({...m,cgram,wave,vram})
      const pixels=new Uint8Array(192*192*4)
      gl.readPixels(288,288,192,192,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      return pixels
    }
    function changes(start,end,vram=m.vram) {
      const a=capture(-1,vram),b=capture(1,vram)
      let count=0
      for(let i=start*768;i<end*768;i+=4) {
        if(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])>20) count++
      }
      return count
    }
    if(changes(88,192)<20) throw Error('Missing player ripple')
    if(changes(0,192,dry)) throw Error('Ripple in a drained pool')
    r.characters.draw=()=>{}
    if(changes(0,88)<20) throw Error('Missing shadow ripple')
  })
})

test('Demo 19 freezes at the waterline, supports shadows and restores the pool on thaw',async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  await page.route('**/app.js',route=>route.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  await page.evaluate(async()=>{
    const {boot}=await import('/console.js')
    const {Renderer}=await import('/renderer.js')
    const {ball}=await import('/terrain.js')
    const game=await boot(createSnes9xModule,new Uint8Array(await (await fetch('/cartridge')).arrayBuffer()))
    const m=game.memory,r=new Renderer(document.createElement('canvas')),gl=r.gl
    r.resize(768,672,true)
    const buttons=new Map([[320,8],[435,32],[465,32],[500,256],[620,32],[645,32],[670,32],
      [695,128],[720,128],[745,128],[830,256]])
    let waterline=-Infinity
    for(let n=0;n<=3375;n++) {
      game.step(buttons.get(n)||buttons.get(n-1)||0,0,n!==3280 && n!==3375)
      if(n===3280) {
        r.draw(m)
        if(!r.obstacles.hasWater || r.obstacles.frozen) throw Error('Expected open water')
        // The highest clipped bank vertices mark the liquid shoreline.
        const v=r.obstacles.vertices
        for(let j=0;j<v.length;j+=4)
          if((v[j+3]&255)===131) waterline=Math.max(waterline,v[j+2])
        if(waterline!==1.875) throw Error('Unexpected waterline '+waterline)
      }
    }
    // Center the camera on the original waterline over a solid red pool.
    const target=ball(m.displayRam), transform=r.camera.transform.bind(r.camera)
    target[2]=waterline
    r.camera.transform=(...args)=>({...transform(...args),target,screen:[128,112]})
    r.characters.draw=()=>{}
    const cgram=new Uint8Array(512), pixel=new Uint8Array(4)
    new Uint16Array(cgram.buffer).fill(31)
    r.draw({...m,cgram})
    const ice=r.obstacles.vertices
    for(let j=0;j<ice.length;j+=4) {
      const ink=ice[j+3]&255
      if((ink===130 || ink===131) && ice[j+2]!==waterline)
        throw Error('Ice moved away from the waterline')
    }
    gl.readPixels(384,336,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
    if(!r.obstacles.frozen || Math.abs(r.shadows.players[2]-target[2])>.001 || Math.abs(pixel[0]-56)>1)
      throw Error('Missing shadow at ice height')
    const displayRam=m.displayRam.slice()
    displayRam[0x69da]=0
    r.draw({...m,cgram,displayRam})
    gl.readPixels(384,336,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
    if(r.obstacles.frozen || r.shadows.players[2]!==r.terrain.sample(target[0],target[1]) || pixel[0]!==255)
      throw Error('Ice shadow persisted on thaw')
  })
})

test('HD shadows stop at guarded ledges and outer walls unless the player clears the rail',async t=>{
  const page=await fixturePage()
  t.after(()=>page.close())
  await page.route('**/app.js',route=>route.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  await page.evaluate(async()=>{
    const {boot,courseFrame}=await import('/console.js')
    const {introInput}=await import('/launch.js')
    const {Renderer}=await import('/renderer.js')
    const game=await boot(createSnes9xModule,new Uint8Array(await (await fetch('/cartridge')).arrayBuffer()))
    for(let i=0;i<=3100;i++) game.step(introInput(i),0,i!==3100)
    const m=game.memory, {width}=courseFrame(m)
    const ram=m.ram.slice(),displayRam=m.displayRam.slice(),cgram=new Uint8Array(512)
    new Uint16Array(cgram.buffer).fill(31)
    const r=new Renderer(document.createElement('canvas')),gl=r.gl
    r.resize(1024,896,true)
    r.characters.draw=r.markers.draw=r.rails.draw=r.railShadows.draw=()=>{}
    const transform=r.camera.transform.bind(r.camera), update=r.shadows.update.bind(r.shadows)
    const pixel=new Uint8Array(4)
    function check(y,expected) {
      gl.readPixels(512,448+y,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
      if(Math.abs(pixel[0]-expected)>1) throw Error('Ledge at '+y+': '+pixel+' expected '+expected)
    }
    for(const axis of [0,1]) {
      // A one-step cliff facing the camera. The upper and lower lips
      // project 64 pixels above and below the middle of the wall.
      for(let y=3;y<9;y++) for(let x=3;x<9;x++) for(const bytes of [ram,displayRam]) {
        const i=y*width+x
        bytes[0x6b90+i]=1
        bytes[0x7390+i]=Number(axis ? y>=6 : x<6)
        bytes[0x7b90+i]=0
        bytes[0x8390+i]=0
      }
      r.terrain=null
      const target=axis ? [5.25,6,1.5] : [6,5.25,1.5]
      r.camera.reset()
      r.camera.move(axis ? -45 : 45,0,2)
      r.camera.transform=(...args)=>({...transform(...args),target,screen:[128,112]})
      // Contrast black mortar with red stone. The lowest visible block
      // must stay solid right down to the lower floor on both axes.
      const stone=new Uint16Array(cgram.buffer)
      stone[125]=stone[126]=0
      r.shadows.update=(view,f,terrain)=>update({...view,items:[],hdGuide:new Map()},f,terrain,[])
      r.draw({...m,ram,displayRam,cgram})
      check(-60,255)
      stone[125]=stone[126]=31
      for(const [offset,height] of [[-.02,3],[.02,3],[.02,1.2]]) {
        const dot=[target[0],target[1],height]
        dot[axis]+=axis ? -offset : offset
        const hdGuide=new Map([[{layout:0x8f25},dot]])
        r.shadows.update=(view,f,terrain)=>update({...view,items:[],hdGuide},f,terrain,[])
        r.draw({...m,ram,displayRam,cgram})
        check(68,height>2 ? 56 : 255)
        check(0,height>2 ? 112 : 255)
        check(-68,56)
      }
      const dot=[...target]
      dot[axis]+=axis ? .02 : -.02
      dot[2]=3
      // Guide dots and the landing pin use the same clearance as the player.
      const data=new DataView(displayRam.buffer,displayRam.byteOffset)
      const {STEP}=await import('/terrain.js')
      const player=[...dot]
      for(const [j,value] of player.slice(0,2).entries()){
        data.setUint16(0xd8aa+j*8,Math.round(value*65536),true)
        data.setUint16(0xd8ae+j*8,Math.floor(value),true)
      }
      data.setUint16(0x87e,0,true)
      displayRam[0x8390+Math.floor(dot[1])*width+Math.floor(dot[0])]=0xb0
      for(const lowerFloor of [1,0]) for(const guarded of [false,true]) {
        for(const bytes of [ram,displayRam])
          bytes[0x6b90+(axis ? 5*width+5 : 5*width+6)]=lowerFloor
        for(const bytes of [ram,displayRam])
          bytes[0x7b90+(axis ? 6*width+5 : 5*width+5)]=guarded ? (axis ? 1 : 2) : 4
        r.terrain=null
        for (const layout of [0x8f25,0x8f57]) for (const height of [2,2.49,2.5]) {
          const hdGuide=new Map([[{layout},[dot[0],dot[1],height]]])
          r.shadows.update=(view,f,terrain)=>update({...view,ram:displayRam,items:[],hdGuide},f,terrain,[])
          r.draw({...m,ram,displayRam,cgram})
          check(66,56)
          check(0,guarded && height<2.5 ? 255 : 112)
          if (lowerFloor) check(-65,guarded && height<2.5 ? 255 : 56)
        }
        for(const height of [2,2.49,2.5,3]) {
          data.setUint16(0xd8ba,Math.round(height*STEP),true)
          data.setUint16(0xd8be,Math.floor(height*STEP/65536),true)
          r.shadows.update=(view,f,terrain)=>update({...view,ram:displayRam,
            items:[{layout:0x9533}],hdGuide:new Map()},f,terrain,[])
          r.draw({...m,ram,displayRam,cgram})
          check(68,56)
          check(0,guarded && height<2.5 ? 255 : 112)
          if(lowerFloor) check(-68,guarded && height<2.5 ? 255 : 56)
        }
        // Straddle the end of the rail. Sample the wall on the opposite
        // side of the seam from the player, in both directions.
        const along=1-axis
        for (const delta of [-.01,.01]) {
          target[along]=5-delta
          const point=[dot[0],dot[1],2]
          point[along]=5+delta
          const hdGuide=new Map([[{layout:0x8f25},point],[{layout:0x8f57},point]])
          r.shadows.update=(view,f,terrain)=>update({...view,ram:displayRam,items:[],hdGuide},f,terrain,[])
          r.draw({...m,ram,displayRam,cgram})
          check(0,guarded ? 255 : 112)
        }
        r.shadows.update=(view,f,terrain)=>update({...view,ram:displayRam,
          items:[{layout:0x9533}],hdGuide:new Map()},f,terrain,[])
        displayRam[0x8390+(axis ? 6*width+4 : 4*width+5)]=0xb0
        for(const delta of [-.04,.04]) {
          target[along]=5-delta
          data.setUint16(0xd8aa+along*8,Math.round((5+delta)*65536),true)
          data.setUint16(0xd8ae+along*8,Math.floor(5+delta),true)
          for(const height of [2,2.5]) {
            data.setUint16(0xd8ba,Math.round(height*STEP),true)
            data.setUint16(0xd8be,0,true)
            r.draw({...m,ram,displayRam,cgram})
            check(68,56)
            check(0,guarded && height<2.5 ? 255 : 112)
            if(lowerFloor) check(-68,guarded && height<2.5 ? 255 : 56)
          }
        }
        target[along]=5.25
        data.setUint16(0xd8aa+along*8,16384,true)
        data.setUint16(0xd8ae+along*8,5,true)
      }
    }
  })
})

test('HD shadows are circular on a ramp and continuous across its foot',async () => {
  const page=await fixturePage()
  await page.route('**/app.js',route=>route.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  await page.evaluate(async()=>{
    const {boot}=await import('/console.js')
    const {introInput}=await import('/launch.js')
    const {Renderer}=await import('/renderer.js')
    const game=await boot(window.createSnes9xModule,new Uint8Array(await (await fetch('/cartridge')).arrayBuffer()))
    const m=game.memory
    for(let i=0;i<=3100;i++) {
      if(i===2660) {
        m.ram[0x6a5a]=87>>3
        m.ram[0x6a5e]=87&7
      }
      game.step(introInput(i),0,i!==3100)
    }
    const r=new Renderer(document.getElementById('game')), gl=r.gl
    r.resize(768,672)
    const transform=r.camera.transform.bind(r.camera)
    const tilt=Math.atan(1/Math.sqrt(6))*180/Math.PI
    for(const seam of [false,true]) {
      // Look normal to the ramp, then bisect the angle between ramp
      // and level floor. Isolate each shadow on solid red.
      const target=seam ? [17,3.5,2] : [16.5,3.5,2.5]
      const pitch=90-tilt/(seam?2:1)
      r.camera.reset()
      r.camera.move(45,pitch-30,2)
      r.camera.transform=(...args)=>({...transform(...args),target,screen:[128,112]})
      const probe={...m,cgram:new Uint8Array(512),displayRam:(m.displayRam ?? m.ram).slice()}
      new Uint16Array(probe.cgram.buffer).fill(31)
      if(seam) {
        // Move the player in a renderer-only copy, above the crease.
        const data=new DataView(probe.displayRam.buffer)
        data.setUint16(0xd8aa,0,true)
        data.setUint16(0xd8ae,17,true)
        data.setUint16(0xd8b2,32768,true)
        data.setUint16(0xd8b6,3,true)
        data.setUint16(0xd8be,3,true)
      }
      r.draw(probe)
      const pixels=new Uint8Array(104*104*4)
      gl.readPixels(384-52,336-52,104,104,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      const radius=6*(seam?7:8)
      let edge=0
      for(let y=0;y<104;y++) for(let x=0;x<104;x++) {
        const d=Math.hypot(x-51.5,(y-51.5)/(seam?Math.sin(pitch*Math.PI/180):1))
        const red=255-pixels[4*(104*y+x)]
        if((d<radius-1 && Math.abs(red-199)>1) || (d>radius+1 && red!==0))
          throw Error('Shadow coverage '+[seam,x,y,d,red])
        if(red>0 && red<198) edge++
      }
      if(edge<100) throw Error('Missing shadow anti-aliasing')
    }
  })
  await page.close()
})

test('WebGL replay, pixel parity, unchanged game memory and palette events',async () => {
  const page = await fixturePage()
  // Drive the exact same console and renderer with deterministic inputs
  // instead of the app's wall clock.
  await page.route('**/app.js',r=>r.fulfill({body:'',contentType:'text/javascript'}))
  await page.goto(url)
  const frames = await page.evaluate(async () => {
    const {boot,word} = await import('/console.js')
    const {Renderer,palette} = await import('/renderer.js')
    const {spriteView} = await import('/sprites.js')
    const {project} = await import('/terrain.js')
    const {introInput} = await import('/launch.js')
    const rom = new Uint8Array(await (await fetch('/cartridge')).arrayBuffer())
    const make = () => boot(window.createSnes9xModule,rom)
    const r = new Renderer(document.getElementById('game'))
    const gl = r.gl, data = new Uint8Array(256*224*4)
    // Sample the actual material on all nine face normals, with each
    // checker color, using the currently bound course palette.
    const {fragment,surfaceColors} = await import('/shaders.js')
    const swatches = gl.createProgram()
    for (const [type,source] of [
      [gl.VERTEX_SHADER, `#version 300 es
        out vec3 world;
        out vec2 uv;
        out vec3 submerged;
        flat out int face;
        flat out int tile;
        void main() {
          face=0;
          tile=0;
          submerged=vec3(0.);
          uv=vec2(0.);
          gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);
          // Put the two sample rows at checker centers y=0 and y=0.5.
          world=vec3(0.,gl_Position.y*.5+.25,0.);
        }`],
      [gl.FRAGMENT_SHADER, fragment.split('void main()')[0] + `
        uniform int sourceInk;
        void main() {
          int i=int(gl_FragCoord.x);
          color=material(sourceInk,normalize(vec3(i%3-1,i/3-1,sqrt(6.))),checkerCoverage(vec2(0.),vec2(0.)));
        }`],
    ]) {
      const shader=gl.createShader(type)
      gl.shaderSource(shader,source)
      gl.compileShader(shader)
      gl.attachShader(swatches,shader)
    }
    gl.linkProgram(swatches)
    if (!gl.getProgramParameter(swatches,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(swatches))
    function contrast() {
      const program=gl.getParameter(gl.CURRENT_PROGRAM)
      const viewport=gl.getParameter(gl.VIEWPORT)
      gl.viewport(0,0,9,2)
      gl.useProgram(swatches)
      gl.uniform1i(gl.getUniformLocation(swatches,'palette'),1)
      gl.uniform1f(gl.getUniformLocation(swatches,'brightness'),1)
      gl.uniform4f(gl.getUniformLocation(swatches,'rotation'),1,0,Math.sqrt(.75),.5)
      gl.uniform3fv(gl.getUniformLocation(swatches,'reflectance'),surfaceColors(r.paletteRows,1,r.surface))
      const samples=new Uint8Array(18*4)
      function sample(live,ink) {
        gl.uniform1i(gl.getUniformLocation(swatches,'lighting'),+live)
        gl.uniform1i(gl.getUniformLocation(swatches,'sourceInk'),ink)
        gl.drawArrays(gl.TRIANGLES,0,3)
        gl.readPixels(0,0,9,2,gl.RGBA,gl.UNSIGNED_BYTE,samples)
      }
      // Row-major normals from (-1,-1) through (+1,+1). The same
      // triangle must keep its pair even across a baked tile seam.
      const expected=[61,116,59,117,115,114,61,116,59,
                      62,121,60,122,120,119,62,121,60]
      for (const ink of [115,122,59,46,123,126,39,42]) {
        sample(false,ink)
        for (const [i,index] of expected.entries()) for (let c=0;c<3;c++)
          if (samples[4*i+c] !== r.colors[4*index+c])
            throw Error('Wrong Original Lighting color for swatch '+i+', source ink '+ink)
      }
      sample(true,115)
      // Unit illumination on flat ground recovers each ink's reference
      // color. Switching camera direction or projection cannot change it.
      for (const [i,scale,bias] of [[4,.92487451,26.57727],[13,.90461105,29.22565]]) {
        for (let c=0;c<3;c++) {
          const target=Math.min(255,scale*r.colors[4*expected[i]+c]+bias)
          if (Math.abs(samples[4*i+c]-target)>1) throw Error('Wrong flat checker calibration')
        }
      }
      const home=samples.slice()
      gl.uniform4f(gl.getUniformLocation(swatches,'rotation'),-1,0,Math.sqrt(.75),.5)
      gl.uniform1i(gl.getUniformLocation(swatches,'perspective'),1)
      gl.uniform1f(gl.getUniformLocation(swatches,'zoom'),1)
      sample(true,115)
      if (!samples.every((v,i)=>v===home[i])) throw Error('Diffuse lighting changed with camera')
      gl.uniform1i(gl.getUniformLocation(swatches,'perspective'),0)
      gl.viewport(...viewport)
      gl.useProgram(program)
      const brightness=i=>.2126*samples[i*4]+.7152*samples[i*4+1]+.0722*samples[i*4+2]
      let min=255, pairs=0, meanMin=255
      for (let i=0;i<9;i++) for (let j=0;j<i;j++) {
        // Grid neighbors share a tangent. Inside cells an axial slope
        // can meet another axial slope, or a diagonal can meet a flat.
        const axial=k=>k%3===1 || Math.floor(k/3)===1
        if (i%3!==j%3 && Math.floor(i/3)!==Math.floor(j/3) &&
            i!==4 && j!==4 && !(axial(i)&&axial(j))) continue
        pairs++
        const average=k=>(brightness(k)+brightness(k+9))/2
        meanMin=Math.min(meanMin,Math.abs(average(i)-average(j)))
        for (const row of [0,9])
          min=Math.min(min,Math.abs(brightness(row+i)-brightness(row+j)))
      }
      if (pairs!==26) throw Error('Incomplete slope comparison')
      return {min,meanMin}
    }
    if (gl.getContextAttributes().antialias) throw Error('Unexpected antialiasing')
    let meanError
    function differences(m) {
      r.draw(m)
      gl.readPixels(0,0,256,224,gl.RGBA,gl.UNSIGNED_BYTE,data)
      if (gl.getError() !== gl.NO_ERROR) throw Error('WebGL error')
      let count=0, error=0
      for (let y=0;y<224;y++) for (let x=0;x<256;x++) {
        const i=(y*256+x)*4, j=((223-y)*256+x)*4
        if (data[j]!==m.frame[i] || data[j+1]!==m.frame[i+1] || data[j+2]!==m.frame[i+2]) count++
        for (let c=0;c<3;c++) error+=Math.abs(data[j+c]-m.frame[i+c])
      }
      meanError = error/(256*224*3)
      return count
    }
    const results = []
    function checkNativeRails(m) {
      r.camera.reset()
      r.lighting=false
      differences(m)
      const colors=new Uint8Array(256*4)
      palette(m.cgram,colors)
      const matches=(a,i,k)=>[0,1,2].every(c=>a[i*4+c]===colors[k*4+c])
      let lines=0, shadows=0
      for (let i=0;i<256*224;i++) {
        const j=(223-(i>>8))*256+(i&255)
        const green=matches(m.frame,i,127)
        if (green!==matches(data,j,127)) throw Error('Native rail mismatch at '+i)
        if (green) lines++
        if (i>=256 && matches(m.frame,i-256,127) && matches(m.frame,i,124)) {
          if (!matches(data,j,124)) throw Error('Native shadow mismatch at '+i)
          shadows++
        }
      }
      if (lines<300 || shadows<100) throw Error('Rail fixture missed the course')
    }
    function checkCamera(m) {
      function render(memory) {
        r.draw(memory)
        const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight
        const pixels=new Uint8Array(w*h*4)
        gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
        if (gl.getError()!==gl.NO_ERROR) throw Error('Camera WebGL error')
        return new Uint32Array(pixels.buffer)
      }
      const native=render(m)
      if (r.aaEnabled || !render(m).every((v,i)=>v===native[i]))
        throw Error('Anti-aliasing leaked into native mode')
      r.camera.perspective=true
      const projected=render(m)
      if (projected.filter((v,i)=>v!==native[i]).length<12000)
        throw Error('Perspective did not change the native view')

      // Measure coverage after xBRZ. Recoloring the source palette can
      // change which corners xBRZ blends, including their alpha.
      function spriteCoverage() {
        const draw=r.characters.draw, mask=new Uint8Array(768*672*4)
        r.characters.draw=function() {
          gl.clearColor(1,1,1,1)
          gl.clear(gl.COLOR_BUFFER_BIT)
          gl.blendFunc(gl.ZERO,gl.ONE_MINUS_SRC_ALPHA)
          draw.call(this)
          gl.readPixels(0,0,768,672,gl.RGBA,gl.UNSIGNED_BYTE,mask)
          gl.clearColor(0,0,0,0)
        }
        r.draw(m)
        r.characters.draw=draw
        return mask
      }
      r.resize(768,672)
      if (!r.aaEnabled) throw Error('HD should enable anti-aliasing')
      for (const perspective of [false,true]) {
        r.camera.perspective=perspective
        if (perspective) r.camera.move(147,-12,.78)
        r.antialias=false
        const sharp=render(m)
        // A black shadow preserves each check's hue and matches the
        // native shadow's brightness when averaged over the two checks.
        if (!perspective) {
          const drawShadow=r.railShadows.draw
          r.railShadows.draw=()=>{}
          const bare=render(m)
          r.railShadows.draw=drawShadow
          const inks=new Uint32Array(r.colors.buffer)
          const luma=k=>.2126*r.colors[4*k]+.7152*r.colors[4*k+1]+.0722*r.colors[4*k+2]
          const transmission=2*luma(124)/(luma(115)+luma(120))
          for(const ink of [115,120]) {
            let samples=0
            for(let i=0;i<sharp.length;i++) {
              if(bare[i]!==inks[ink] || sharp[i]===bare[i]) continue
              for(let c=0;c<3;c++) {
                const expected=transmission*r.colors[ink*4+c]
                if(Math.abs(((sharp[i]>>(8*c))&255)-expected)>2)
                  throw Error('Rail shadow tint mismatch on checker '+ink+' at '+i)
              }
              samples++
            }
            if(samples<10) throw Error('Missing rail shadow on checker '+ink)
          }
        }
        const coverage=spriteCoverage()
        r.antialias=true
        const smooth=render(m)
        if (!r.target) throw Error('Expected geometry multisampling')
        const green=new Uint32Array(r.colors.buffer)[127]
        let edges=0, objects=0, rail=0, railEdges=0
        for (let i=0;i<sharp.length;i++) {
          const x=i%768, y=671-Math.floor(i/768)
          const k=Math.floor(y/3)*256+Math.floor(x/3)
          const overlay=r.mask[k] && r.mask[k-1] && r.mask[k+1] && r.mask[k-256] && r.mask[k+256]
          const obj=coverage[4*i]===0
          if (obj) objects++
          if (sharp[i]===green) rail++
          if (sharp[i]===smooth[i]) continue
          // Filtered outlines can transmit coverage changes underneath.
          if (overlay || obj) throw Error('AA changed artwork at '+[x,y])
          if (sharp[i]===green) railEdges++
          edges++
        }
        if (railEdges<40 || railEdges>rail*.5) throw Error('Expected smooth rail edges and solid centers')
        // Black shadow on red ground, green tube. A single full shadow
        // reduces red from 255 to 99 (12 out of 31 in the SNES palette).
        const rails={...m,cgram:new Uint8Array(512)}
        rails.cgram[115*2]=rails.cgram[120*2]=31
        rails.cgram[124*2]=12
        rails.cgram[127*2]=224
        rails.cgram[127*2+1]=3
        const drawShadow=r.railShadows.draw
        r.railShadows.draw=()=>{}
        const background=render(rails)
        r.railShadows.draw=drawShadow
        const isolated=render(rails)
        let shadowEdge=0, lineEdge=0
        for (let i=0;i<isolated.length;i++) {
          if (r.mask[Math.floor((671-Math.floor(i/768))/3)*256+Math.floor(i%768/3)]) continue
          const pixel=isolated[i]
          const red=pixel&255, green=(pixel>>8)&255
          if ((background[i]&255)===255) {
            if (red<97) throw Error('Rail shadow blended twice at '+i)
            if (red>101 && red<255 && !green) shadowEdge++
          }
          if (green>0 && green<255) lineEdge++
        }
        if (shadowEdge<30 || lineEdge<100)
          throw Error('Missing anti-aliasing on rail or shadow '+[lineEdge,shadowEdge])
        if (edges<150 || edges>sharp.length*.06 || rail<100 || (perspective && objects<500))
          throw Error('Unexpected terrain, rail or sprite coverage '+[edges,rail,objects])
      }
      r.camera.reset()
      r.camera.perspective=false
      r.resize(256,224)
      if (!render(m).every((v,i)=>v===native[i])) throw Error('Original view did not restore')
    }
    // On the first tee the ROM extends grass a quarter pixel below
    // each front rim. Count the corrected samples above the HUD separately.
    function correctedRim() {
      let count=0
      for (let y=118;y<175;y++) {
        const matches = (x,index) => {
          const j=4*((223-y)*256+x)
          return [0,1,2].every(c=>data[j+c]===r.colors[index*4+c])
        }
        if (y>=142 && [123,125].some(i=>matches(2*(y-142),i))) count++
        if ([124,126].some(i=>matches(255-2*(y-118),i))) count++
      }
      return count
    }
    // Center the front and opposite corners of the first tee at (128,80).
    // Check both sides from the very first sample below the slope, across
    // a full horizontal joint and multiple vertical joints at 3x resolution.
    function checkWalls(m) {
      r.antialias=false
      r.resize(768,672)
      const pixels=new Uint8Array(768*672*4)
      const pixel=(x,y)=>pixels.slice(4*((671-y)*768+x),4*((671-y)*768+x)+3).join()
      const palette=i=>r.colors.slice(4*i,4*i+3).join()
      function matchesStone(color,base,step) {
        const mid=4*base, dark=mid+4
        return color.split(',').every((v,c)=>{
          const expected=r.colors[dark+c]+step*(r.colors[mid+c]-r.colors[dark+c])
          return Math.abs(v-Math.max(0,Math.min(255,expected)))<.51
        })
      }
      for (const live of [false,true]) for (const reverse of [false,true]) {
        r.lighting=live
        r.camera.reset()
        if (reverse) r.camera.move(180,0)
        r.camera.panX=reverse ? 64 : 24
        r.camera.panY=reverse ? -160 : -114
        r.draw(m)
        gl.readPixels(0,0,768,672,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
        const shades=new Set()
        for (const side of [-1,1]) {
          const colors=[]
          for (let d=150;d<306;d++) {
            const x=side<0 ? 383-d : 384+d
            const rim=240-(d+.5)/2
            for (let y=Math.round(rim);y<rim+95;y++) {
              // At 3x, two sample centers land exactly on the edges of
              // the centered joint. Check the interior here and AA below.
              const distance=Math.abs((d+48)%96-47.5)
              if (distance===1.5) continue
              const mortar=distance<1.5 || Math.abs(y+.5-rim-48)<4.5
              const value=pixel(x,y)
              colors[+mortar] ??= value
              if (value!==colors[+mortar]) throw Error('Wall seam at '+[live,reverse,x,y])
            }
          }
          if (colors[0]===colors[1]) throw Error('Missing joints')
          if (live && !reverse) {
            // Both visible faces use the same stone and mortar under one light.
            const base=side<0 ? 123 : 124
            for (const [i,color] of colors.entries()) {
              const reference=palette(base+2*i).split(',').map(Number)
              if (color.split(',').some((c,j)=>Math.abs(c-reference[j])>18))
                throw Error('Incorrect wall lighting on side '+side)
            }
          }
          if (!live && reverse) {
            const step=side<0 ? .25 : 1.5
            if (!colors.every((v,i)=>matchesStone(v,123+2*i,step)))
              throw Error('Wrong back wall colors')
          } else if (!live) {
            const base=side<0 ? 123 : 124
            if (colors[0]!==palette(base) || colors[1]!==palette(base+2))
              throw Error('Wrong original wall colors')
          }
          shades.add(colors[0])
        }
        if (shades.size!==2) throw Error('Wall corner lost its shading')
        const sharp=pixels.slice()
        r.antialias=true
        r.draw(m)
        gl.readPixels(0,0,768,672,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
        r.antialias=false
        // The two half-covered edge pixels must balance across each
        // cell boundary, including on the opposite side of the course.
        for (const side of [-1,1]) for (const d of [192,288]) {
          const center=384+side*d, y=240-d/2+24
          if (pixel(center-2,y)!==pixel(center+1,y) ||
              pixel(center-2,y)===pixel(center-1,y) ||
              pixel(center-2,y)===pixel(center-3,y))
            throw Error('Off-center vertical mortar joint')
        }
        // Sample inside the wall, away from its silhouette and the floor.
        let blended=0
        for (let d=150;d<306;d++) {
          const rim=240-(d+.5)/2
          for (let y=Math.round(rim)+3;y<rim+92;y++) {
            const i=4*((671-y)*768+384+d)
            if (pixels[i]===sharp[i]) continue
            const vertical=Math.abs((d+48)%96-47.5)
            if (vertical!==1.5 && Math.abs(Math.abs(y+.5-rim-48)-4.5)>1) throw Error('Blurred brick interior')
            blended++
          }
        }
        if (blended<100) throw Error('Missing mortar smoothing')
      }
      r.camera.reset()
      r.camera.move(0,-90,.5)
      r.lighting=false
      r.draw(m)
      gl.readPixels(0,0,768,672,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      const bottom=new Set()
      for (let y=292;y<380;y++) for (let x=330;x<432;x++) bottom.add(pixel(x,y))
      if (r.camera.pitch>=0 || bottom.size!==2) throw Error('Expected a shaded stone underside')
      for (const base of [123,125]) {
        if (![...bottom].some(v=>matchesStone(v,base,-.125))) throw Error('Wrong underside colors')
      }
      r.camera.reset()
      r.antialias=true
      r.resize(256,224)
    }
    // In a 3x render the centers of the 3x3 blocks still map to native
    // pixel centers. HD should reconstruct edges between them in menus too.
    function checkUpscale(m,course) {
      r.antialias=false
      const native = data.slice()
      const large = new Uint8Array(native.length*9)
      r.resize(768,672)
      r.draw(m)
      gl.readPixels(0,0,768,672,gl.RGBA,gl.UNSIGNED_BYTE,large)
      let detail=0
      for (let y=0;y<224;y++) for (let x=0;x<256;x++) {
        const i=y*256+x
        const fixed = !course || r.mask[(223-y)*256+x]
        const source=fixed ? native : large
        const ref=fixed ? i : (3*y+1)*768+3*x+1
        for (let dy=0;dy<3;dy++) for (let dx=0;dx<3;dx++) {
          const j=(3*y+dy)*768+3*x+dx
          if (source[4*ref]===large[4*j] && source[4*ref+1]===large[4*j+1] &&
              source[4*ref+2]===large[4*j+2]) continue
          if (fixed && dx===1 && dy===1) throw Error('Upscale changed menu or HUD pixel center at '+[x,y])
          detail++
        }
      }
      if (course && detail<1000) throw Error('Expected subpixel terrain detail')
      if (!course) {
        if (detail<1000) throw Error('Missing HD menu filtering')
        // The diamond background uses single-pixel diagonals. They
        // should form a solid stroke, while checker dithering stays put.
        const frame=m.frame.slice()
        for(let y=0;y<16;y++) for(let x=0;x<48;x++) {
          const on=x<16 ? x===y : x<32 ? x+y===31 : (x+y)%2
          const i=4*(256*y+x)
          frame.fill(on ? 255 : 0,i,i+3)
          frame[i+3]=255
        }
        r.draw({...m,frame})
        gl.readPixels(0,672-48,144,48,gl.RGBA,gl.UNSIGNED_BYTE,large)
        for(let y=9;y<39;y++) {
          const red=x=>large[4*((47-y)*144+x)]
          for(const x of [y,95-y])
            if(red(x-1)<200 || red(x+1)<200 || red(x+4)>20) throw Error('Broken or blurred diagonal')
          for(let x=105;x<135;x++)
            if(red(x)!==255*((Math.floor(x/3)+Math.floor(y/3))%2)) throw Error('Dither smoothed away')
        }
      }
      if (course) {
        // One full period of flat grass centered on a four-way corner.
        // At 30° the diamond edges run two pixels across for each row.
        for (const live of [false,true]) {
          r.lighting=live
          r.draw(m)
          gl.readPixels(360,672-150,96,48,gl.RGBA,gl.UNSIGNED_BYTE,large)
          const sharp=large.slice(0,96*48*4)
          r.antialias=true
          r.draw(m)
          gl.readPixels(360,672-150,96,48,gl.RGBA,gl.UNSIGNED_BYTE,large)
          r.antialias=false
          const dark=sharp[4*48], light=sharp[4*96*24]
          for (let y=0;y<48;y++) for (let x=0;x<96;x++) {
            const distance=Math.abs(x+.5-48)-2*Math.abs(y+.5-24)
            const i=4*(y*96+x)
            if ((sharp[i]>150)!==(distance>0))
              throw Error('Upscaled checker mismatch at '+[live,x,y])
            // This patch contains no slope breaks. Only pixels crossed
            // by the checker grid should blend, in either lighting mode.
            if (Math.abs(distance)===.5) {
              if (large[i]<=dark || large[i]>=light)
                throw Error('Aliased checker edge at '+[live,x,y])
            } else if (large[i]!==sharp[i]) throw Error('Blurred tile interior at '+[live,x,y])
          }
        }
        r.lighting=false
      }
      r.antialias=true
      r.resize(256,224)
    }
    function checkSwitch(m,day) {
      // Look straight at the symbol on the same raised switch before
      // and after the shot. Only the sun covers its center in white.
      const [x,y]=project(r.field,[5.5,6.5,r.terrain.sample(5.5,6.5)])
      r.camera.panX=128-(x-r.field.sx)
      r.camera.panY=100-(y-r.field.sy)
      r.resize(768,672)
      const colors=new Uint8Array(512)
      colors[2*73]=31
      colors[2*74+1]=124
      r.draw({...m,cgram:colors})
      const pixel=new Uint8Array(4)
      gl.readPixels(384,671-294,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
      if(pixel[day?0:2]!==255) throw Error('Incorrect HD switch symbol '+[day,...pixel])
      r.resize(256,224)
      r.camera.reset()
    }
    function checkWideSky(m) {
      // Pan the course away and sample above the HUD. A 256-pixel sky
      // must fill the entire width with the same zoom on both axes.
      r.camera.panX=4096
      function sky(wide) {
        r.widescreen=wide
        const w=r.viewWidth
        r.resize(w,224,false)
        r.draw(m)
        const pixels=new Uint32Array(w*224)
        gl.readPixels(0,0,w,224,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(pixels.buffer))
        return pixels
      }
      const wide=sky(true), normal=sky(false)
      if(new Set(normal.subarray(80*256)).size<4) throw Error('Missing sky fixture')
      for(let y=80;y<224;y++) for(let x=0;x<398;x++) {
        // At an exact texel boundary, interpolation can round either way.
        if(((x+.5)*256)%398===0 || ((y+.5-112)*256)%398===0) continue
        const sx=Math.floor((x+.5)*256/398)
        const sy=Math.floor(112+(y+.5-112)*256/398)
        if(wide[398*y+x]!==normal[256*sy+sx]) throw Error('Sky zoom mismatch at '+[x,y])
      }
      r.camera.reset()
    }
    function check(n,game) {
      const m = game.memory
      const before = [m.ram,m.vram,m.cgram,m.oam,game.sram].map(buffer=>buffer.slice())
      r.camera.reset()
      r.lighting = true
      const lit = differences(m)
      const field = r.field
      if (n===1080) checkUpscale(m,false)
      const row = { n, lit, meanError, map:field?.id, color:word(m.cgram,230) }
      if (field) Object.assign(row,contrast())
      if (field) {
        if (n===3100 || n===2150) {
          // A diagnostic palette in the renderer only. Replace every
          // pre-shaded checker color, leaving the two base colors alone.
          const probe = {...m,cgram:m.cgram.slice()}
          for (const index of [50,51,52,53,55,56,57,58,59,60,61,62,114,116,117,119,121,122])
            probe.cgram.fill(0,2*index,2*index+2)
          for (const angle of [0,57]) {
            r.camera.reset()
            r.camera.move(angle,0)
            differences(m)
            const baseline=data.slice()
            differences(probe)
            if (!baseline.every((v,i)=>v===data[i])) throw Error('Baked shade at frame '+n+', yaw '+angle)
          }
          r.camera.reset()
          r.lighting=false
          // A subpixel pan exercises 3D Original Lighting at the native
          // scale without activating the unmodified cartridge frame.
          r.camera.panX=.001
          differences(m)
          if (n===3100) row.rim=correctedRim()
          const original=data.slice()
          differences(probe)
          if (original.every((v,i)=>v===data[i])) throw Error('Palette probe missed the slopes')
          r.camera.move(57,20,.85)
          if (differences(m)<15000) throw Error('Orbit did not leave the cartridge view')
          r.camera.reset()
        }
        r.lighting = false
        row.unlit = differences(m)
        if (n===2150 || n===2800) checkSwitch(m,n===2150)
        if (n===3100) {
          checkWideSky(m)
          checkUpscale(m,true)
          checkNativeRails(m)
          checkCamera(m)
          checkWalls(m)
        }
        r.lighting = true
        r.camera.move(57,20,.85)
        row.moved = differences(m)
        r.camera.reset()
        if (differences(m)!==lit) throw Error('Camera did not reset')
      }
      for (const [i,bytes] of [m.ram,m.vram,m.cgram,m.oam,game.sram].entries())
        if (!bytes.every((b,j) => b===before[i][j])) throw Error('Renderer wrote console memory')
      results.push(row)
    }
    const game = await make(), reference = await make()
    const checkpoints = new Set([480,1080,1880,2170,2880,3100,3320,3500,3700,3800,4000,4200,4700])
    const fades=new Set([2743,2750,2756,4500,4507,4513])
    for (let n=0;n<=4700;n++) {
      let pad = introInput(n)
      if ([3110,3111,3150,3151].includes(n)) pad=1024
      if ([3210,3211,3320,3321,3371,3372].includes(n)) pad=256
      game.step(pad,0,!checkpoints.has(n) && !fades.has(n))
      reference.step(pad)
      if (fades.has(n)) {
        r.resize(512,448)
        r.camera.perspective=true
        r.draw(game.memory)
        const brightness=game.memory.registers[0]
        if(!r.field || brightness===15 || gl.getError()) throw Error('Lost 3D during fade at '+n)
        // Compare the brightest red in 5-bit space. The 6-bit green
        // expansion has a larger step when brightness crosses halfway.
        const red=Math.max(...r.colors.filter((_,i)=>i%4===0))>>3
        if(red!==Math.round(31*brightness/15))
          throw Error('Course missed the brightness fade at '+n)
        r.camera.perspective=false
        r.resize(256,224)
      }
      if (checkpoints.has(n)) {
        check(n,game)
        if (!game.memory.ram.every((b,i)=>b===reference.memory.ram[i]))
          throw Error('WRAM diverged from uninterrupted playback at '+n)
      }
    }

    // Perimeter rails on the sixth hole straddle ramps and cliff faces.
    const ramps = await make()
    for (let n=0;n<=3100;n++) {
      if (n===2660) ramps.memory.ram[0x6a5e]=5
      ramps.step(introInput(n),0,n!==3100)
    }
    checkNativeRails(ramps.memory)

    // Isolated test fixture only. Select Whispy Woods 8 before the ROM
    // loads a versus hole. The shot and switch activation use normal input.
    const versus = await make()
    const night = new Set([2150,2500,2600,2800])
    for (let n=0;n<=2800;n++) {
      if (n===1616) versus.memory.ram[0x6a5e]=7
      let a=0,b=0
      if (n===320 || n===321) a=8
      if (n===435 || n===436) a=32
      if (n>=500 && n<1700 && n%100<2) a=n>=1200 && n<1500 ? 32 : 256
      if (n>=900 && n<1700 && n%100===21) b=n>=1200 && n<1500 ? 32 : 256
      if ([2120,2160,2200].includes(n)) b=2048
      if ([2280,2380,2412].includes(n)) b=256
      versus.step(a,b,!night.has(n) && n!==2100)
      if (n===1809 || n===1854) {
        const m=versus.memory, view=spriteView(m,180,m.displayRam)
        if (!view.items.some(o=>o.layout===0x9933) ||
            !view.vram.subarray(0xfc00,0xfd20).every((v,i)=>v===m.vram[0xfc00+i]))
          throw Error('Player two turned before aiming')
      }
      if (n===2100) {
        // P2 aims down-left. A 45° orbit matches 45 right taps on pad 2.
        const view=spriteView(versus.memory,45)
        const player=view.items.find(item=>item.bucket===1)
        if (player?.layout!==0x9963 ||
            !view.vram.subarray(0xfc00,0xfd20).every((v,i)=>v===rom[0x6e92c+i]))
          throw Error('Wrong facing on player two’s turn')
      }
      if (night.has(n)) check(n,versus)
    }
    // The score panel cuts through the portrait's top and bottom rows.
    // The interior must match filtering the fully composited PPU frame.
    for(let n=2801;n<=4100;n++) versus.step(n>3200 && n%137<2 ? 256 : 0,0,n!==4100)
    const portrait=(gutter,source)=>{
      r.widescreen=!!gutter
      r.resize((256+2*gutter)*4,224*4,true)
      r.draw(source)
      const pixels=new Uint8Array(26*4*30*4*4)
      gl.readPixels((19+gutter)*4,(224-202)*4,26*4,30*4,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      return pixels
    }
    const referencePortrait=portrait(0,{frame:versus.memory.frame,registers:[]})
    for(const gutter of [0,71]) {
      const pixels=portrait(gutter,versus.memory)
      if(pixels.some((v,i)=>Math.abs(v-referencePortrait[i])>1))
        throw Error('Two-player portrait seam with gutter '+gutter)
    }
    return results
  })
  const at = n => frames.find(frame => frame.n===n)
  for (const n of [480,1080,1880,2170,4700]) {
    assert.equal(at(n).map,undefined)
    assert.equal(at(n).lit,0)
  }
  for (const n of [2880,3100,3320,3500,3700,3800,4000,4200]) {
    assert.equal(at(n).map,0)
    // Accurate Lighting prioritizes adjacent face contrast over color parity.
    assert.ok(at(n).min >= 1 && at(n).meanMin >= 3)
    assert.equal(at(n).unlit,0,'All-off cartridge frame '+n)
    assert.ok(at(n).moved > 15000)
  }
  for (const n of [2150,2500,2600,2800]) {
    assert.equal(at(n).map,135)
    assert.ok(at(n).min >= 1 && at(n).meanMin >= 3)
    assert.equal(at(n).unlit,0,'All-off two-player frame '+n)
    assert.ok(at(n).moved > 15000)
  }
  assert.equal(at(3100).color,0x456a)
  assert.equal(at(4000).color,0x1c20)
  assert.equal(at(2150).color,0x456a)
  assert.equal(at(2800).color,0x1c20)
  assert.ok(at(3100).min >= 6)
  // A geometric crease can differ from the stair steps in the SNES tiles.
  assert.equal(at(3100).rim,90)
  console.table(frames.map(({n,map,lit,unlit,meanError,meanMin})=>({
    frame:n,map,minFaceGap:meanMin?.toFixed(2),meanError:meanError.toFixed(3),litMatches:57344-lit,originalShadeMatches:57344-(unlit??lit)
  })))
  await page.close()
})
