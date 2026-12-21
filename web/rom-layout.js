// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
// LoROM cartridge identification. The emulator always gets the original
// bytes. Only the HD renderer needs a common view of the game's tables.
export const ROM_HASH = '0f984dc5fe8293f75e3b8fad98b0cb564706d9b1e3902b56415aa399c2d4df2b'
export const romError='Choose Kirby’s Dream Course, Kirby Bowl or a compatible ROM hack (.smc or .sfc).'
export const word = (bytes,i) => bytes[i] | (bytes[i+1]<<8)
export const spriteBuckets = Array.from({length:10},(_,i)=>0x2884 + 0x182*i)

// Some modified cartridges end in a partial bank. Snes9x loads in
// 8 KiB blocks. Keep those bytes in the ROM and its Netplay digest.
export const headerSize=size=>size%0x2000
export function validSize(size) {
  const header=headerSize(size)
  return (header===0 || header===512) && size-header>=0x100000 && size-header<=0x400000
}

// Try the US location first. For relocated tables, look for a distinctive
// byte inside the structure and validate the surrounding data.
function locate(rom,usual,offset,byte,check) {
  if (check(usual)) return usual
  for (let i=rom.indexOf(byte,offset);i!==-1;i=rom.indexOf(byte,i+1)) {
    if (check(i-offset)) return i-offset
  }
  return -1
}
function fingerprint(rom,start,count) {
  let h=2166136261
  for(let i=start;i<start+count;i++) h=Math.imul(h^rom[i],16777619)
  return h>>>0
}

// Read the WRAM operands from the player dispatch and terrain sampling
// routines. Require the map width and shape array to move together.
function operand(rom,pattern,index) {
  const at=locate(rom,0,0,pattern[0],i=>pattern.every((v,k)=>v===null || rom[i+k]===v))
  if (at<0) throw Error(romError)
  return word(rom,at+index)
}
const shifts=new WeakMap()
function adjust(value,delta) {
  return value>=0x8d00+delta && value<0xff00 ? value-delta : value
}
export function spritePointer(rom,value) {
  return adjust(value,shifts.get(rom)??0)
}

export function detectLayout(rom) {
  if ((rom[0x7fd5]&0xef)!==0x20 || rom[0x7fd8]!==3) throw Error(romError)
  // 100 fixed-point elevations, stored as separate low and high words.
  const levels=locate(rom,0x40000,2,0x82,i=>{
    for(let n=0;n<100;n++)
      if (word(rom,i+2*n)+65536*word(rom,i+200+2*n)!==n*0x5a82) return false
    return true
  })
  // Collision planes for 28 shapes, plus the flat and diagonal cut data.
  const ramps=locate(rom,0x9d81,16,1,i=>word(rom,i+18)===2 && fingerprint(rom,i,224)===2322881125)
  const flats=locate(rom,0x9569,132,0x82,i=>word(rom,i+134)===0x5a82 && fingerprint(rom,i+128,120)===3578040869)
  // A LoROM pointer's low 15 bits give its offset inside the bank.
  // The first five player frames have distinctive strides.
  const poses=locate(rom,0x49295,0x29e,0x7e,i=>{
    const first=word(rom,i)
    return first===(i&0x7fff)+0x829e && word(rom,i+2)===first+48 &&
      word(rom,i+4)===first+96 && word(rom,i+6)===first+129 && word(rom,i+8)===first+162
  })
  if (levels<0 || ramps<0 || flats<0 || poses<0) throw Error(romError)
  const player=operand(rom,[0xca,0xca,0x10,null,0xae,null,null,0xb5,0x4f,0x85,0x67],5)-0x1803
  const map=operand(rom,[0x84,0x10,0xad,null,null,0xeb,5,6],3)-0x8b92
  const shapes=operand(rom,[0x85,0x12,0xbd,null,null,0x29,0xff,0],3)-0x6b90
  if (map!==shapes || Math.abs(map)>0x800 || Math.abs(player)>0x400) throw Error(romError)
  const delta=word(rom,poses)-0x9533
  const poseBank=0x80 | (poses>>15)
  // Kirby Bowl and its derivatives insert tasks before the course actors.
  // The lightning routine spawns seven consecutive children with the same
  // parent. Their immediate task numbers identify the actor numbering.
  const children=locate(rom,0,0,0xa9,i=>{
    const first=word(rom,i+1)
    if (Math.abs(first-0x55)>16) return false
    for(let n=0;n<7;n++) {
      const p=i+n*24
      if (rom[p]!==0xa9 || word(rom,p+1)!==first+n || rom[p+3]!==0x22 ||
          word(rom,p+10)!==0x579c || word(rom,p+13)!==0x579c) return false
    }
    return true
  })
  const taskDelta=children<0 ? 0 : word(rom,children+1)-0x55
  // The carrier belongs to a later task group. Read its spawn operand
  // independently in case tasks were inserted between the two groups.
  const rescue=locate(rom,0x1960c,0,0xa9,i=>
    rom[i-4]===0x9e && word(rom,i-3)===0x589c && rom[i-1]===0x5a &&
    rom[i]===0xa9 && !rom[i+2] && rom[i+3]===0x22 &&
    word(rom,i+7)===0x9968 && word(rom,i+9)===0x531c)
  const carrier=rescue<0 ? 0xac+taskDelta : rom[rescue+1]
  const standing=locate(rom,0x6dbac,864+6,1,i=>word(rom,i+872)===0x0302 &&
    fingerprint(rom,i+864,96)===3404053751)
  const source=poses-0x595
  if (source<0 || source+0x7000>rom.length) throw Error(romError)
  const view=new Uint8Array(rom.subarray(0,0x100000))
  view.set(rom.subarray(levels,levels+400),0x40000)
  view.set(rom.subarray(flats,flats+248),0x9569)
  view.set(rom.subarray(ramps,ramps+224),0x9d81)
  view.set(rom.subarray(source,source+0x7000),0x48d00)
  if (standing>=0) view.set(rom.subarray(standing,standing+15*288),0x6dbac)
  if (delta) shifts.set(view,delta)
  if (!map && !player && !delta && !taskDelta && carrier===0xac && poseBank===0x89) return {rom:view}

  function update(src,dst) {
    dst.set(src)
    dst.set(src.subarray(0x17fb+player,0x1805+player),0x17fb)
    dst.set(src.subarray(0x69da+map,0x10000+map),0x69da)
    const put=(i,v)=>{ dst[i]=v; dst[i+1]=v>>8 }
    // Some builds store a sentinel instead of the cell count.
    put(0x8b90,word(dst,0x8b92)*word(dst,0x8b94))
    if (taskDelta || carrier!==0xac) for(let slot=0;slot<128;slot+=2) {
      const native=word(src,0x4e1c+slot), task=native-taskDelta
      if (native===carrier) put(0x4e1c+slot,0xac)
      else if (task>=0x46 && task<=0x6c) put(0x4e1c+slot,task)
    }
    // Player recovery checks both halves of the far pointer when the
    // native viewport culls a player or their shadow during a pan.
    for(let i=0;i<32;i+=2) {
      if (word(src,0xbbe+i)!==poseBank) continue
      put(0xbbe+i,0x89)
      put(0xb9e+i,adjust(word(src,0xb9e+i),delta))
    }
    if (!delta) return
    for (const base of spriteBuckets) {
      const count=Math.min(128,word(dst,base+0x180))
      for(let i=base;i<base+count;i+=2) put(i,adjust(word(src,i),delta))
    }
    for(let i=0x5e1c;i<0x5e1c+128;i+=2) put(i,adjust(word(src,i),delta))
  }
  return {rom:view,update}
}
