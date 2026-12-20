// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { word, courseFrame, courseIntro } from './console.js'
import { Camera, Terrain } from './terrain.js'
import { buildRails, maskNativeRails, railFlashes } from './rails.js'
import { Obstacles, poolFrozen, waterCoverage } from './obstacles.js'
import { billboards, courseObjects, cupState, GroundShadows, guide, overlayMask, spriteView, teeVisible } from './sprites.js'
import { markerMesh } from './markers.js'
import { ArtAtlas } from './art.js'
import { ArtTexture } from './xbrz.js'
import { vertex, fragment, surfaceColors } from './shaders.js'

// Extend the 224-line picture to the nearest whole pixel at 16:9.
// An even width keeps the original 256 columns on the same pixel grid.
const WIDE_WIDTH = Math.round(224 * 16 / 9)

function program(gl) {
  const id = gl.createProgram()
  for (const [stage, code] of [[gl.VERTEX_SHADER, vertex],[gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(stage)
    gl.shaderSource(shader, code)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader))
    gl.attachShader(id,shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(id)
  if (!gl.getProgramParameter(id, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(id))
  gl.useProgram(id)
  return id
}

// Progressive blue noise for the water switch. Pick the least crowded
// of 16 remaining candidates, using a wrapped Gaussian density field.
// At high coverage this also breaks up clusters of the remaining holes.
function waterNoise() {
  const size=512*256
  const mask=new Uint8Array(size), density=new Float32Array(size)
  const free=Uint32Array.from({length:size},(_,i)=>i)
  const kernel=Float32Array.from({length:49},(_,i)=>
    Math.exp(-((i%7-3)**2+(Math.floor(i/7)-3)**2)/(2*1.5**2)))
  let seed=123456789
  for(let count=size;count>0;count--) {
    let best=0, low=Infinity
    for(let j=0;j<16;j++) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0
      const k=Math.floor(seed*count/4294967296)
      if(density[free[k]]<low) {
        best=k
        low=density[free[k]]
      }
    }
    const p=free[best]
    free[best]=free[count-1]
    mask[p]=(size-count)>>9
    let i=0
    for(let y=-3;y<=3;y++) {
      const row=(p+y*512)&(255<<9)
      for(let x=-3;x<=3;x++) density[row+((p+x)&511)]+=kernel[i++]
    }
  }
  return mask
}
let dissolveMask

function texture(gl, program, unit, name, width, height, internal, format, type) {
  gl.activeTexture(gl.TEXTURE0+unit)
  const t = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D,t)
  gl.texStorage2D(gl.TEXTURE_2D,1,internal,width,height)
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST)
  gl.uniform1i(gl.getUniformLocation(program,name),unit)
  return (data,rows=height) => {
    gl.activeTexture(gl.TEXTURE0+unit)
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,width,rows,format,type,data)
  }
}

function mesh(gl, instanced) {
  const vao = gl.createVertexArray(), buffer = gl.createBuffer()
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ARRAY_BUFFER,buffer)
  for (let i=0; i< (instanced ? 2 : 1); ++i) {
    gl.enableVertexAttribArray(i)
    gl.vertexAttribPointer(i,4,gl.FLOAT,false,instanced ? 32 : 16,i*16)
    gl.vertexAttribDivisor(i,instanced ? 1 : 0)
  }
  gl.bindVertexArray(null)
  return {
    upload(vertices) {
      gl.bindBuffer(gl.ARRAY_BUFFER,buffer)
      gl.bufferData(gl.ARRAY_BUFFER,vertices,instanced ? gl.STREAM_DRAW : gl.STATIC_DRAW)
      this.count = vertices.length / (instanced ? 8 : 4)
    },
    draw() {
      gl.bindVertexArray(vao)
      if (instanced) gl.drawArraysInstanced(gl.TRIANGLES,0,6,this.count)
      else gl.drawArrays(gl.TRIANGLES,0,this.count)
      gl.bindVertexArray(null)
    },
  }
}

// Match the core's BGR555 -> RGB565 -> RGBA conversion, including the
// sixth green bit. Read CGRAM every frame, even if the mesh hasn't moved.
function writeInk(out,i,value,brightness) {
  const r = Math.round((value&31)*brightness/15)
  const g = Math.round(((value>>5)&31)*brightness/15)
  const b = Math.round(((value>>10)&31)*brightness/15)
  out[i*4] = (r<<3)|(r>>2)
  out[i*4+1] = (g<<3)|((g>>4)<<2)|(g>>3)
  out[i*4+2] = (b<<3)|(b>>2)
  out[i*4+3] = 255
}

export function palette(cgram, out, brightness=15) {
  for (let i=0; i<256; i++) writeInk(out,i,word(cgram,i*2),brightness)
}

// Row zero is the surface palette. Preserve the original in row one
// for shared inks in sprites, the cup and segmented markings.
export function coursePalette({cgram,registers,glows},out,hd) {
  const brightness=registers[0]
  palette(cgram,out,brightness)
  out.copyWithin(1024,0,1024)
  if(!hd || !glows) return
  for(const {ink,from,to,age,ticks} of glows.colors) {
    if(age>=ticks || word(cgram,2*ink)!==to) continue
    writeInk(out,ink,from,brightness)
    // Blend after expansion so intermediate colors have 8-bit precision.
    for(let i=ink*4;i<ink*4+3;i++)
      out[i]=Math.round(out[i]+(out[i+1024]-out[i])*age/ticks)
  }
}
const words = bytes => new Uint16Array(bytes.buffer,bytes.byteOffset,bytes.length/2)

// Only the sky and solid geometry go through the multisample buffer.
// The canvas stays single-sampled for the pixel art drawn afterwards.
function terrainTarget(gl,samples) {
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight
  const framebuffer = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer)
  function attach(attachment,format) {
    const buffer = gl.createRenderbuffer()
    gl.bindRenderbuffer(gl.RENDERBUFFER,buffer)
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER,samples,format,w,h)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER,attachment,gl.RENDERBUFFER,buffer)
    return buffer
  }
  const color = attach(gl.COLOR_ATTACHMENT0,gl.RGB8)
  const depth = attach(gl.DEPTH_STENCIL_ATTACHMENT,gl.DEPTH24_STENCIL8)
  gl.bindRenderbuffer(gl.RENDERBUFFER,null)
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
  gl.bindFramebuffer(gl.FRAMEBUFFER,null)
  function dispose() {
    gl.deleteFramebuffer(framebuffer)
    gl.deleteRenderbuffer(color)
    gl.deleteRenderbuffer(depth)
  }
  if (!complete) {
    dispose()
    return null
  }
  return {
    framebuffer, dispose,
    resolve() {
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,null)
      gl.blitFramebuffer(0,0,w,h,0,0,w,h,gl.COLOR_BUFFER_BIT,gl.NEAREST)
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER,null)
    },
  }
}

// Keep terrain depth separate from sprite depth. A screen-facing sprite
// can extend below its support or into a wall beside it. Test the pivot
// against the visible plane without moving the sprite past other objects.
function occlusionTarget(gl,u) {
  const framebuffer=gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer)
  function attach(unit,attachment,format) {
    const t=gl.createTexture()
    gl.activeTexture(gl.TEXTURE0+unit)
    gl.bindTexture(gl.TEXTURE_2D,t)
    gl.texStorage2D(gl.TEXTURE_2D,1,format,gl.drawingBufferWidth,gl.drawingBufferHeight)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST)
    gl.framebufferTexture2D(gl.FRAMEBUFFER,attachment,gl.TEXTURE_2D,t,0)
    return t
  }
  const depth=attach(6,gl.DEPTH_ATTACHMENT,gl.DEPTH_COMPONENT24)
  const plane=attach(7,gl.COLOR_ATTACHMENT0,gl.RGBA8)
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)
    throw new Error('Could not create the sprite occlusion buffer.')
  return {
    begin() {
      // Keep attached textures out of the shader's sampler bindings.
      gl.uniform1i(u.sceneDepth,0)
      gl.uniform1i(u.scenePlane,0)
      gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer)
      gl.clear(gl.DEPTH_BUFFER_BIT)
    },
    end() {
      gl.bindFramebuffer(gl.FRAMEBUFFER,null)
      gl.uniform1i(u.sceneDepth,6)
      gl.uniform1i(u.scenePlane,7)
      gl.clear(gl.DEPTH_BUFFER_BIT)
    },
    dispose() {
      gl.deleteTexture(depth)
      gl.deleteTexture(plane)
      gl.deleteFramebuffer(framebuffer)
    }
  }
}

export class Renderer {
  camera = new Camera()
  lighting = false
  upscale = false
  widescreen = false
  antialias = true
  target = null
  surface = new Float32Array(18)
  paletteRows = new Uint8Array(256*4*2)
  colors = this.paletteRows.subarray(0,256*4)
  mask = new Uint8Array(256*224)
  shadows = new GroundShadows()
  constructor(canvas) {
    const gl = this.gl = canvas.getContext('webgl2',{alpha:false,antialias:false,depth:true,stencil:true})
    if (!gl) throw new Error('This game needs WebGL 2. Enable hardware acceleration in your browser.')
    gl.disable(gl.DITHER)
    gl.depthFunc(gl.LEQUAL)
    const counts = format => gl.getInternalformatParameter(gl.RENDERBUFFER,format,gl.SAMPLES)
    const color = counts(gl.RGB8), depth = counts(gl.DEPTH24_STENCIL8)
    this.aaSamples = [4,2].find(n => color.includes(n) && depth.includes(n)) ?? 0
    const p = program(gl)
    this.u = Object.fromEntries(['pass','nativeView','viewWidth','menuGrid','reflectance','brightness','lighting','upscale','filtered','antialias','perspective','rotation','origin','target','screen','zoom','sky','spriteBase','playerShadows','playerProjection','courseWidth','cup','water','sceneDepth','scenePlane']
      .map(name => [name,gl.getUniformLocation(p,name)]))
    this.video = texture(gl,p,0,'video',256,224,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE)
    this.palette = texture(gl,p,1,'palette',256,2,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE)
    this.ram = texture(gl,p,2,'ram',256,256,gl.R16UI,gl.RED_INTEGER,gl.UNSIGNED_SHORT)
    this.vram = texture(gl,p,3,'vram',256,128,gl.R16UI,gl.RED_INTEGER,gl.UNSIGNED_SHORT)
    this.overlay = texture(gl,p,4,'overlay',256,224,gl.R8UI,gl.RED_INTEGER,gl.UNSIGNED_BYTE)
    this.shadowCells = texture(gl,p,5,'shadowCells',64,34,gl.RGBA32F,gl.RGBA,gl.FLOAT)
    const dissolve=texture(gl,p,9,'dissolve',512,256,gl.R8,gl.RED,gl.UNSIGNED_BYTE)
    dissolve(dissolveMask ??= waterNoise())
    this.art=new ArtAtlas()
    this.artTexture=new ArtTexture(gl,p)
    this.ground = mesh(gl,false)
    this.cutGround = mesh(gl,false)
    this.rails = mesh(gl,false)
    this.railShadows = mesh(gl,false)
    this.flashes = mesh(gl,false)
    this.obstacleMesh = mesh(gl,false)
    this.shadowSurfaces = mesh(gl,false)
    this.movingArt = mesh(gl,false)
    this.markers = mesh(gl,false)
    this.characters = mesh(gl,true)
  }

  get aaEnabled() {
    return this.upscale && this.antialias
  }

  releaseTarget() {
    this.target?.dispose()
    this.target = null
  }

  resize(width, height, upscale = width !== this.viewWidth || height !== 224) {
    const {gl} = this
    const modeChanged = this.upscale !== upscale
    this.upscale = upscale
    if (gl.canvas.width === width && gl.canvas.height === height) return modeChanged
    this.releaseTarget()
    this.occlusion?.dispose()
    this.occlusion=null
    gl.canvas.width = width
    gl.canvas.height = height
    gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight)
    return true
  }

  get originalView() {
    return this.camera.home && !this.camera.perspective && !this.upscale && !this.widescreen
  }

  get viewWidth() {
    return this.widescreen ? WIDE_WIDTH : 256
  }

  draw(memory) {
    const {gl,u,camera} = this
    const originalView = this.originalView
    const field = this.field = courseFrame(memory,!originalView)
    const {ram, vram, registers} = memory
    if (field && this.aaEnabled && this.aaSamples > 0) {
      this.target ??= terrainTarget(gl,this.aaSamples)
      if (this.target) gl.bindFramebuffer(gl.FRAMEBUFFER,this.target.framebuffer)
      else this.aaSamples = 0
    } else if (this.target) this.releaseTarget()
    this.video(memory.frame)
    gl.disable(gl.DEPTH_TEST)
    gl.uniform1i(u.pass,0)
    gl.uniform1f(u.viewWidth,this.viewWidth)
    // At higher resolution a native underlay would leave a stair-stepped
    // outline outside the mesh. Draw the sky behind it just as in orbit.
    gl.uniform1i(u.nativeView,!field || originalView)
    gl.uniform1i(u.upscale,this.upscale)
    gl.uniform1i(u.filtered,false)
    gl.uniform1i(u.antialias,this.aaEnabled)
    gl.uniform1i(u.lighting,this.lighting)
    gl.uniform1f(u.brightness,memory.registers[0]/15)
    gl.uniform1i(u.perspective,camera.perspective)
    // At home with all options off, display the PPU frame exactly.
    // Moving the camera re-enters the 3D path at native resolution.
    if (!field || (originalView && !this.lighting)) {
      if (this.upscale) {
        const intro=!field && courseIntro(memory)
        if (intro) {
          coursePalette(memory,this.paletteRows,false)
          this.palette(this.paletteRows)
          gl.uniform2i(u.sky,word(memory.scroll,0)%32,word(memory.scroll,2)%16)
          gl.uniform1i(u.filtered,true)
          this.art.intro(memory.frame,new Uint32Array(this.paletteRows.buffer,0,256))
        }
        this.artTexture.update(null,intro ? this.art.pixels : memory.frame,intro)
        const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight
        gl.uniform4f(u.menuGrid,w/2,h/2,this.viewWidth/w,-224/h)
      }
      gl.drawArrays(gl.TRIANGLES,0,3)
      if (!field) this.terrain = null
      return
    }
    if (!this.terrain || this.terrain.id !== field.id || this.terrain.width !== field.width ||
        this.terrain.height !== field.height) {
      this.terrain = new Terrain(memory,field)
      this.obstacles = null
      this.ground.upload(this.terrain.vertices)
      this.railLines = []
      const shadows=[]
      this.rails.upload(buildRails(ram,this.terrain,this.railLines,shadows))
      this.railShadows.upload(new Float32Array(shadows))
    }
    coursePalette(memory,this.paletteRows,this.upscale)
    this.palette(this.paletteRows)
    if (this.lighting) gl.uniform3fv(u.reflectance,surfaceColors(this.paletteRows,registers[0]/15,this.surface))
    // In the final ascent the live BG3 map is the new sky. Treating it
    // as HUD would paste the entire unprojected PPU frame over the board.
    let background=memory
    if (field.starSky || field.id===184) {
      const skyRam=ram.slice()
      skyRam.set(vram.subarray(0x7800,0x8000),0xdadc)
      background={...memory,ram:skyRam}
    }
    this.ram(words(background.ram))
    const sprites = originalView ? null : spriteView(memory,camera.yaw,memory.displayRam)
    overlayMask(this.mask,background,field,originalView)
    if (sprites && this.widescreen) {
      sprites.gutter=(this.viewWidth-256)/2
      sprites.hud=this.mask
    }
    // Mark matched impacts before packing sprites. The flat flash is
    // still needed as a fallback when no rail can be identified.
    const flashes = this.upscale && railFlashes(sprites,field,this.railLines)
    const actors = sprites && courseObjects(sprites,field,this.terrain)
    const cup = this.upscale && cupState(actors,sprites.vram)
    if (sprites) {
      this.shadows.update(sprites,field,this.terrain,actors,this.upscale)
      this.shadowCells(this.shadows.cells)
      gl.uniform1i(u.courseWidth,field.width)
      gl.uniform3fv(u.playerShadows,this.shadows.players)
      gl.uniform4fv(u.playerProjection,this.shadows.playerProjection)
      if (cup) gl.uniform4fv(u.cup,cup)
      let pieces=billboards(sprites,field,this.terrain,this.upscale,actors)
      if (this.upscale) {
        const inks=new Uint32Array(this.paletteRows.buffer,1024,256)
        const packed=this.art.pack(pieces,sprites.vram,(registers[1]&7)*16384,inks,this.viewWidth)
        if (packed) {
          this.art.background(background,inks,this.mask)
          this.artTexture.update(this.art)
          gl.uniform1i(u.filtered,true)
          pieces=packed
        }
      }
      this.characters.upload(pieces)
    }
    this.vram(words(sprites?.vram ?? vram))
    gl.uniform2i(u.sky,field.skyX,field.skyY)
    gl.drawArrays(gl.TRIANGLES,0,3)

    const transform = camera.transform(sprites?.ram ?? ram,field,this.terrain,this.upscale,this.viewWidth)
    gl.uniform3fv(u.target,transform.target)
    gl.uniform2fv(u.screen,transform.screen)
    gl.uniform4fv(u.rotation,transform.rotation)
    gl.uniform1f(u.zoom,transform.zoom ?? camera.zoom)
    gl.uniform2f(u.origin,field.ox,field.oy)
    gl.uniform1i(u.pass,1)
    gl.enable(gl.DEPTH_TEST)
    gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT)
    const frozen=poolFrozen(sprites?.ram ?? ram)
    if (this.upscale && (!this.obstacles || (this.obstacles.hasWater && this.obstacles.frozen!==frozen))) {
      this.obstacles = new Obstacles(ram,this.terrain,frozen)
      this.obstacleMesh.upload(this.obstacles.vertices)
      this.shadowSurfaces.upload(this.obstacles.shadowSurfaces)
      this.cupIndex = null
    }
    // The cup location depends on which enemy survives. Only recut the
    // course when that cell changes, never for a frame of the rim cycle.
    const index = cup ? Math.floor(cup[0])+field.width*Math.floor(cup[1]) : -1
    const cut = this.upscale && (cup || this.obstacles.openings.size)
    if (cut && index!==this.cupIndex) {
      this.cutGround.upload(this.terrain.buildMesh(this.obstacles.openings,cup))
      this.cupIndex=index
    }
    const floor = cut ? this.cutGround : this.ground
    floor.draw()
    if (this.upscale) {
      const changes = this.obstacles.update(memory,teeVisible(sprites))
      if (changes) this.movingArt.upload(changes)
      if (this.obstacles.hasWater) {
        // Each eight-tick palette step spans a quarter sine cycle.
        // Keep the game clock linear so only the turnaround eases.
        const displacement = frozen ? 0 : Math.sin((memory.wave ?? 0) * Math.PI / 2)
        gl.uniform2f(u.water,waterCoverage(vram),displacement)
      }
      gl.uniform1i(u.pass,5)
      this.obstacleMesh.draw()
      if (this.obstacles.moving.length) this.movingArt.draw()
      if (this.shadowSurfaces.count) {
        gl.uniform1i(u.pass,6)
        gl.enable(gl.BLEND)
        gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
        gl.depthMask(false)
        this.shadowSurfaces.draw()
        gl.depthMask(true)
        gl.disable(gl.BLEND)
      }
      gl.uniform1i(u.pass,1)
    }
    // At the original camera and resolution the cartridge supplies
    // the exact pixels. Elsewhere draw rails with the rest of the course.
    if (!originalView) {
      // Round caps overlap at joins. Mark covered samples once, even
      // where coplanar triangles produce slightly different depths.
      gl.enable(gl.STENCIL_TEST)
      gl.stencilFunc(gl.EQUAL,0,1)
      gl.stencilOp(gl.KEEP,gl.KEEP,gl.INCR)
      gl.depthMask(false)
      gl.enable(gl.BLEND)
      gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
      this.railShadows.draw()
      gl.depthMask(true)
      gl.disable(gl.STENCIL_TEST)
      gl.disable(gl.BLEND)
      this.rails.draw()
    }
    if (flashes) {
      this.flashes.upload(flashes)
      this.flashes.draw()
    }
    if (this.upscale) {
      const markers=markerMesh(guide(sprites,field,this.terrain,true),actors,this.terrain,transform.rotation)
      this.markers.upload(markers)
      gl.uniform1i(u.pass,7)
      this.markers.draw()
    }
    this.target?.resolve()
    if (!originalView) {
      this.occlusion ??= occlusionTarget(gl,u)
      this.occlusion.begin()
      gl.uniform1i(u.pass,4)
      floor.draw()
      // Only terrain carries cliff heights. Obstacle faces use the same
      // attribute for palette and material IDs, including recessed edges.
      gl.uniform1i(u.pass,9)
      if (this.upscale) {
        this.obstacleMesh.draw()
        if (this.obstacles.moving.length) this.movingArt.draw()
      }
      this.rails.draw()
      if (flashes) this.flashes.draw()
      if (this.upscale) {
        gl.uniform1i(u.pass,8)
        this.markers.draw()
      }
      this.occlusion.end()
      gl.uniform1i(u.pass,2)
      gl.uniform1i(u.spriteBase,(registers[1]&7)*8192)
      gl.enable(gl.BLEND)
      gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
      this.characters.draw()
    }
    gl.disable(gl.DEPTH_TEST)
    if (originalView && this.rails.count)
      maskNativeRails(this.mask,memory.frame,this.colors)
    this.overlay(this.mask)
    gl.uniform1i(u.pass,3)
    gl.drawArrays(gl.TRIANGLES,0,3)
    gl.disable(gl.BLEND)
  }
}
