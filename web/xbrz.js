// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { atlasHeight, atlasWidth, spriteRow } from './art.js'

// One synchronous scratch buffer can serve multiple WebGL contexts.
// Allocate it only when the first HD frame is rendered.
let compiled, scaler
if (typeof window !== 'undefined') {
  try {
    const response=await fetch(window.xbrzBinary ?? 'xbrz.wasm')
    if (!response.ok) throw Error('xbrz.wasm HTTP '+response.status)
    compiled=await WebAssembly.compile(await response.arrayBuffer())
  } catch (error) {
    console.error(error)
  }
}

export function createScaler(module) {
  const wasm = new WebAssembly.Instance(module).exports
  wasm._initialize()
  const input = new Uint32Array(wasm.memory.buffer,wasm.input(),atlasWidth*(atlasHeight-spriteRow))
  return (pixels,stride,width,height,alpha,factor,first=0,last=height) => {
    // xBRZ reads a two-pixel neighborhood around the requested slice.
    for (let y=Math.max(0,first-2);y<Math.min(height,last+2);y++)
      input.set(pixels.subarray(y*stride,y*stride+width),y*width)
    const ptr=wasm.scale(factor,width,height,alpha,first,last)
    if (!ptr) throw Error('Invalid xBRZ image dimensions')
    return new Uint8Array(wasm.memory.buffer,ptr,width*(last-first)*factor*factor*4)
  }
}

export class ArtTexture {
  xbrz = true

  constructor(gl,program) {
    if (!compiled) throw Error('Could not load xBRZ. Check the game files and refresh.')
    this.gl=gl
    this.limit=Math.min(6,Math.floor(gl.getParameter(gl.MAX_TEXTURE_SIZE)/atlasHeight))
    this.uniform=gl.getUniformLocation(program,'artScale')
    gl.uniform1i(gl.getUniformLocation(program,'art'),8)
    gl.activeTexture(gl.TEXTURE8)
    gl.bindTexture(gl.TEXTURE_2D,gl.createTexture())
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST)
    this.resize(1)
  }

  resize(factor) {
    if (this.factor===factor) return
    const {gl}=this
    gl.activeTexture(gl.TEXTURE8)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,atlasWidth*factor,atlasHeight*factor,0,gl.RGBA,gl.UNSIGNED_BYTE,null)
    gl.uniform1i(this.uniform,factor)
    this.factor=factor
    this.previous=new Map()
  }

  update(art,frame,alpha=false) {
    this.resize(this.xbrz ? this.limit : 1)
    if (!art) {
      this.region(new Uint32Array(frame.buffer,frame.byteOffset,256*224),256,0,256,224,alpha)
      return
    }
    // The wrapped sky, HUD and sprite strip have independent gutters.
    // Menus and sky share offset zero, so switching always dirties both.
    this.region(art.pixels,atlasWidth,0,260,260,true)
    this.region(art.pixels,atlasWidth,260,art.viewWidth+4,spriteRow-260,true)
    if (art.rows>spriteRow)
      this.region(art.pixels,atlasWidth,spriteRow,atlasWidth,art.rows-spriteRow,true)
  }

  region(source,stride,top,width,height,alpha) {
    const {gl,factor}=this
    const pixels=source.subarray(stride*top)
    let prev=this.previous.get(top), first=height, last=0
    if (!prev || prev.length!==width*height) {
      prev=new Uint32Array(width*height)
      this.previous.set(top,prev)
      first=0
      last=height
    } else {
      for (let y=0;y<height;y++) {
        const offset=y*stride, dest=y*width
        let x=0
        while (x<width && pixels[offset+x]===prev[dest+x]) x++
        if (x===width) continue
        first=Math.min(first,y)
        last=y+1
      }
    }
    if (first>=last) return
    for (let y=first;y<last;y++)
      prev.set(pixels.subarray(y*stride,y*stride+width),y*width)
    let data
    if (factor===1) {
      // The dirty-row cache is already tightly packed in RGBA order.
      data=new Uint8Array(prev.buffer,first*width*4,(last-first)*width*4)
    } else {
      first=Math.max(0,first-2)
      last=Math.min(height,last+2)
      scaler ??= createScaler(compiled)
      data=scaler(pixels,stride,width,height,alpha,factor,first,last)
    }
    gl.activeTexture(gl.TEXTURE8)
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,(top+first)*factor,width*factor,(last-first)*factor,gl.RGBA,gl.UNSIGNED_BYTE,data)
  }
}
