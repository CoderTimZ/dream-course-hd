// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
// 0 means the two-controller setup menus. During gameplay use the
// simulation's slot, not the one-frame-old display queue or camera.
export function turn({ram,registers}) {
  if (ram[0x17ff]!==1) return 1
  if (registers[7]!==0x51) return 0
  return ram[0x1803]&2 ? 2 : 1
}

function checksum({ram}) {
  let h=2166136261
  for (let i=0;i<ram.length;i++) h=Math.imul(h^ram[i],16777619)
  return h>>>0
}

// The current player clocks the game. Never wait for a network response
// to apply a swing. Followers replay those exact frames, including releases.
export class RoomGame {
  constructor(game,send,play,changed,cache) {
    this.game=game
    this.send=send
    this.play=play
    this.changed=changed
    this.cache=cache
    this.log=new Uint32Array(4*3600*61)
    this.checks=new Map()
    this.count=this.frame=this.due=0
    this.seats=[]
    this.people=[]
    this.menu=[]
    this.remote=this.previous=0
  }

  get driver() { return this.seats[this.mode===2 ? 1 : 0] }
  get active() { return this.id && this.driver===this.id }
  // Older relays only support a clock tied directly to the active seat.
  get running() { return this.clock===undefined ? this.active : this.clock===this.id }
  get owner() { return this.id && this.host===this.id }
  get seat() { return this.seats.indexOf(this.id)+1 }
  get waiting() { return !this.people.some(p=>p.id===this.driver && p.online && !p.away) }

  receive(msg) {
    if (msg instanceof ArrayBuffer) {
      const inputs=new Uint32Array(msg)
      this.log.set(inputs,this.count)
      this.count+=inputs.length
      return
    }
    switch (msg.type) {
      case 'welcome':
        this.id=msg.id
        this.mode=msg.mode
        this.initial=msg.count
        return
      case 'checks':
        if (this.count!==this.initial) throw Error('Incomplete replay.')
        this.checks=new Map(msg.entries)
        this.restore()
        this.syncing=this.frame<this.count
        return
      case 'roster': {
        const {seats,paused,people,host,clock}=msg
        // A roster already in flight when we sent the last frame of a
        // turn must not restart that turn's clock.
        if (msg.mode!==undefined && msg.mode!==this.mode) return
        if (this.seats[1]!==seats[1] || this.seats[0]!==seats[0] || paused ||
            !seats.every(id=>people.some(p=>p.id===id && p.online && !p.away))) this.resetMenu()
        Object.assign(this,{seats,paused,people,host,clock,ready:true})
        break
      }
      case 'frames':
        if (this.count!==msg.from) throw Error('Missing input frames.')
        this.log.set(msg.inputs,this.count)
        this.count+=msg.inputs.length
        if (msg.hash!==undefined) this.checks.set(this.count,msg.hash)
        if (msg.mode===this.mode) return
        this.mode=msg.mode
        if (this.clock!==undefined) this.clock=null
        this.resetMenu()
        break
      case 'menu':
        if (this.mode===0 && this.active && this.menu.length<60) this.menu.push(msg.pad)
        return
      case 'drain':
        this.stopped=true
        this.send({type:'drained',serial:msg.serial})
        return
      case 'resume':
        this.stopped=false
        return
    }
    this.changed()
  }

  resetMenu() {
    this.menu.length=0
    this.remote=this.previous=0
  }

  // Capture a little before the checksum so replay rebuilds the render
  // queues and produces a complete frame even if the room is paused.
  checkpoint() {
    if (!this.cache) return
    if (this.frame%300===270 && this.count-this.frame<=330) this.pending=this.game.saveState()
    if (this.frame%300===0 && this.pending) {
      this.cache.save(this.frame-30,this.pending)
      this.pending=null
    }
  }

  restore() {
    const saved=this.cache?.saved
    if (!saved) return
    this.cache.saved=null
    const end=saved.frame+30
    if (end>this.count || !this.checks.has(end)) return
    const initial=this.game.saveState()
    if (!initial) return
    if (this.game.loadState(saved.bytes)) {
      for (let i=saved.frame;i<end;i++) {
        const input=this.log[i]
        this.game.step(input&4095,input>>>12,i+1<end)
      }
      if (checksum(this.game.memory)===this.checks.get(end)) {
        this.frame=end
        return
      }
    }
    if (!this.game.loadState(initial)) throw Error('Could not reset the emulator. Refresh to rejoin.')
  }

  tick(dt,pad) {
    if (!this.ready) return false
    this.due=Math.min(7,this.due+dt*this.game.hz)
    if (this.mode===0 && this.seat===2 && !this.paused && !this.syncing && pad!==this.previous) {
      this.send({type:'menu',pad})
      this.previous=pad
    }
    if (this.frame<this.count) {
      const gap=this.count-this.frame
      // A small jitter buffer is only for viewers. Always drain through
      // the transfer frame before starting local input on the next tick.
      const buffer=this.running || this.paused || this.waiting ? 0 : 2
      const fast=gap>15 || this.syncing
      const steps=fast ? Math.min(40,gap) :
        Math.min(Math.max(0,gap-buffer),Math.floor(this.due)+(gap>7?1:0))
      for (let i=0;i<steps;i++) {
        const input=this.log[this.frame++]
        const pcm=this.game.step(input&4095,input>>>12,i+1<steps)
        if (this.checks.has(this.frame) && checksum(this.game.memory)!==this.checks.get(this.frame))
          throw Error('The games fell out of sync. Rejoin to replay the room.')
        this.checkpoint()
        if (!fast) this.play(pcm)
      }
      this.due=Math.max(0,Math.min(1,this.due-steps))
      if (this.syncing && this.count-this.frame<=buffer) {
        this.syncing=false
        this.changed()
      }
      return steps>0
    }
    if (!this.running || this.stopped || this.paused) {
      this.due=0
      return false
    }
    if (this.due<1) return false
    const from=this.frame, inputs=[]
    if (turn(this.game.memory)!==this.mode) throw Error('Unexpected turn. Rejoin to sync.')
    while (this.due>=1) {
      const one=!this.active || this.mode===2 ? 0 : pad
      if (!this.mode && this.menu.length) this.remote=this.menu.shift()
      const two=!this.active ? 0 : this.mode===2 ? pad : this.mode===0 ? this.remote : 0
      inputs.push(one | two<<12)
      this.play(this.game.step(one,two))
      this.due--
      this.frame++
      this.checkpoint()
      if (this.frame%300===0 || turn(this.game.memory)!==this.mode) break
    }
    this.count=this.frame
    const mode=turn(this.game.memory)
    const hash=mode!==this.mode || this.frame%300===0 ? checksum(this.game.memory) : undefined
    this.send({type:'frames',from,inputs,mode,hash})
    if (mode!==this.mode) {
      this.mode=mode
      if (this.clock!==undefined) this.clock=null
      this.resetMenu()
      this.changed()
    }
    return true
  }
}
