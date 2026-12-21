// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { FOCAL_LENGTH } from './terrain.js'

// Positions are U, V, height in game units. The camera's
// horizontal axes are the diagonals of the course. 30 degrees at home
// compresses depth by exactly 1/2, giving a 64 x 32 pixel diamond.
export const vertex = `#version 300 es
precision highp float;
layout(location=0) in vec4 point;
layout(location=1) in vec4 piece;
uniform int pass;
uniform vec3 target;
uniform vec2 screen;
uniform float viewWidth;
uniform bool nativeView;
uniform bool filtered;
uniform vec4 rotation;
uniform float zoom;
uniform bool perspective;
uniform vec2 origin;
uniform vec4 cup;
out vec2 uv;
out vec3 submerged;
out vec3 world;
flat out int face;
flat out float cupDrop;
flat out int tile;
flat out int size;
void main() {
  vec2 pos;
  float depth = 0.;
  float bias = 0.;
  bool inScene = pass == 1 || pass >= 4 || (pass == 2 && int(point.w) != 1);
  face = int(point.w);
  cupDrop = 0.;
  tile = int(piece.z);
  size = int(piece.w);
  world = vec3(point.xy, point.z * 0.40824829);
  uv = vec2(0.);
  submerged = vec3(0.);
  if (pass == 0 || pass == 3) {
    // Menus and overlays keep the original pixel grid. For scenery,
    // fit one background across the view and crop vertically about center.
    pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * vec2(viewWidth,224.);
    pos.x -= (viewWidth-256.)*.5;
    uv = pos;
    if (pass == 0 && !nativeView)
      uv = vec2(128.,112.) + (pos - vec2(128.,112.)) * (256./viewWidth);
  } else {
    vec3 d = point.xyz - target;
    vec2 p = vec2(d.x + d.y, d.x - d.y) * 32.;
    float right = dot(p,vec2(rotation.x,-rotation.y));
    float forward = dot(p,rotation.yx);
    float z = 18.4752086 * d.z;
    pos = screen + zoom * vec2(right, forward*rotation.w - z*rotation.z);
    depth = forward*rotation.z + z*rotation.w;
    if (pass == 5) {
      tile = face&255;
      bias = .015*float((face>>8)&255);
    } else if (pass == 1 || pass == 4 || pass >= 6) {
      if (pass==7) uv.x=fract(point.w);
      if (pass==1 && face<=-4) uv.x=fract(-point.w);
      // Give coplanar rail shadows a depth bias without lifting them.
      if (point.w == -2.) bias = .015;
      if (pass == 1 && face == 0)
        uv = origin + vec2(32.*(point.x+point.y),16.*(point.x-point.y-point.z));
    } else {
      // Screen-aligned OBJ pieces share a world anchor. Keep the bottom
      // of a foot or a shadow from sinking into the terrain.
      vec2 corner = vec2((gl_VertexID == 1 || gl_VertexID == 2 || gl_VertexID == 4) ? 1. : 0.,
                         (gl_VertexID == 2 || gl_VertexID == 4 || gl_VertexID == 5) ? 1. : 0.);
      uv = corner * (filtered ? vec2(size&511,size>>9) : vec2(float(size)));
      if (face<=-6) {
        // The packed sprite has a transparent gutter. Allow a wave to
        // move the silhouette outside the original rectangle.
        if (filtered) {
          uv+=corner*2.-1.;
          submerged=vec3(piece.xy+uv+vec2(0.,1.),-6.-point.w);
        }
        face=0;
      }
      vec2 offset = piece.xy + uv;
      if (face == 1) {
        pos = point.xy + offset;
        depth = 8000.;
      } else if (face >= 2) {
        vec2 footprint = vec2(offset.x, 2.*(offset.y+1.));
        float along = dot(footprint,rotation.yx);
        // Flat, +U, -U, +V and -V ground planes for enemy shadows.
        float rise = 0.;
        if (face > 2) {
          float axis = footprint.x + (face <= 4 ? footprint.y : -footprint.y);
          rise = axis * (18.4752086/64.) * ((face&1)==1 ? 1. : -1.);
        }
        pos += zoom * vec2(dot(footprint,vec2(rotation.x,-rotation.y)),along*rotation.w-rise*rotation.z);
        depth += along*rotation.z+rise*rotation.w;
        bias = .6 + .005*float(gl_InstanceID);
      } else {
        pos += zoom * offset;
        // Every piece must use the same depth plane. Otherwise the
        // shadow can poke through the middle of a multi-tile character.
        pos.y += zoom;
        bias = 8. + .01 * float(gl_InstanceID);
        // The vortex passes through the opening. Test its center plane
        // against the real lip instead of pulling it over the near rim.
        if (face==-4) bias=.65;
        // The front roots reach the near edge of a 12px radius at home.
        // Bring them back to the pivot as the view approaches level.
        if (face==-3) pos.y-=zoom*6.*clamp(1.-2.*rotation.w,0.,1.);
        if (face==-2) {
          // Pivot the sinking ball about its center, eight pixels above
          // its foot. A foot-anchored billboard clips the far lip when
          // looking down. Let the near lip do the actual depth test.
          cupDrop=cup.z-point.z;
          pos.y+=zoom*8.*(1.-rotation.z)*smoothstep(0.,.16,cupDrop);
          bias=8.*rotation.w;
        }
        // Entry effects straddle the tee. Keep the full burst and dust
        // in front of the floor, preserving their OBJ order with Kirby.
        if (face==-1 && rotation.w>0.)
          bias+=18.*rotation.z/max(rotation.w,.125);
      }
    }
  }
  vec2 clip = vec2((pos.x-128.)/(viewWidth*.5),1.-pos.y/112.);
  const float orthoRange = 8192.;
  if (perspective && inScene) {
    // Match the orthographic scale at the ball. Pull back on zoom-out
    // and zoom the lens on zoom-in so terrain stays behind the near plane.
    float distanceToBall = ${FOCAL_LENGTH.toFixed(1)} / min(zoom,1.);
    float invDistance = 1. / distanceToBall;
    float w = 1. - depth * invDistance;
    // At normal distances this is the infinite projection z = w - 1/16.
    // As the lens approaches orthographic, keep at least the orthographic
    // depth precision so coplanar inks don't round to the same depth.
    float slope = max(1./orthoRange, invDistance/16.);
    float center = (15./16.) * min(1., invDistance * (orthoRange/16.));
    float z = center*w - slope*depth;
    // Project the biased depth without changing the screen position.
    if (bias > 0.) z -= slope*bias / max(w-bias*invDistance,.001);
    gl_Position = vec4(clip,z,w);
  } else {
    gl_Position = vec4(clip,-(depth+bias)/orthoRange,1.);
  }
}`

// Filmic curve x(1+toe*x)/(1+mid*x+shoulder*x*x). Calibrate the six
// palette inks once per draw, before lighting, by inverting this curve.
const toe=.015, mid=.60093745, shoulder=toe*mid*.88112562
// Separate camera exposure from reflectance to keep every albedo below one.
const exposure=4
const materialInks=[115,120,123,125,67,71]
export function surfaceColors(palette,brightness,out) {
  if (!brightness) return out.fill(0)
  for (let i=0;i<6;i++) for (let c=0;c<3;c++) {
    const index=1024+4*materialInks[i]+c
    let v=palette[index]/brightness, scale=1
    if (i===0) v=.92487451*v+26.57727
    if (i===1) v=.90461105*v+29.22565
    if (i===2 || i===3) {
      const dark=palette[index+4]/brightness
      v=dark+.76278831*(v-dark)+1.69308
      scale=1.13204226
    }
    v=Math.min(1,v/255)
    const y=v<=.04045?v/12.92:((v+.055)/1.055)**2.4
    const b=1-mid*y
    out[3*i+c]=scale*2*y/(exposure*(b+Math.sqrt(b*b+4*y*(toe-shoulder*y))))
  }
  return out
}

export const fragment = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform sampler2D video;
uniform highp sampler2D art;
uniform bool filtered;
uniform highp sampler2D palette;
uniform usampler2D ram;
uniform usampler2D vram;
uniform usampler2D overlay;
uniform highp sampler2D shadowCells;
uniform highp sampler2D sceneDepth;
uniform highp sampler2D scenePlane;
uniform int courseWidth;
uniform vec3 playerShadows[2];
uniform vec4 playerProjection;
uniform vec4 cup;
uniform vec2 water;
uniform highp sampler2D dissolve;
uniform vec4 rotation;
uniform vec3 target;
uniform float zoom;
uniform bool perspective;
uniform int pass;
uniform bool nativeView;
uniform bool lighting;
uniform float brightness;
uniform vec3 reflectance[6];
uniform bool upscale;
uniform bool antialias;
uniform float viewWidth;
uniform vec4 menuGrid;
uniform ivec2 sky;
uniform int spriteBase;
in vec2 uv;
in vec3 submerged;
in vec3 world;
flat in int face;
flat in float cupDrop;
flat in int size;
flat in int tile;
out vec4 color;
int readRAM(int i) {
  int a=i>>1;
  return int(texelFetch(ram,ivec2(a&255,a>>8),0).r);
}
int readVRAM(int a) {
  return int(texelFetch(vram,ivec2(a&255,(a>>8)&127),0).r);
}
vec4 rgb(int i) { return texelFetch(palette,ivec2(i,1),0); }
vec4 surfaceColor(int i) { return texelFetch(palette,ivec2(i,0),0); }

// Work in atlas texels. Each output pixel covers a rectangle on the
// sprite, which can be fractional even in an integer-sized window.
uniform int artScale;
vec4 artWeights(float t,float width) {
  if (width>1.) {
    // Area of each texel inside a shrinking pixel's footprint. This
    // preserves the weight of narrow strokes at every subpixel offset.
    // Limit the footprint to what four taps cover even at extreme zoom-out.
    width=min(width,3.);
    vec4 d=abs(vec4(-1.,0.,1.,2.)-t);
    return clamp(.5*(width+1.)-d,0.,1.)/width;
  }
  if (artScale==1) {
    // Native art keeps hard pixel interiors. Blend across a boundary
    // only in proportion to the screen pixel on either side of it.
    float f=clamp(.5+(t-.5)/max(width,.00001),0.,1.);
    return vec4(0.,1.-f,f,0.);
  }
  // Catmull-Rom interpolation for xBRZ magnification.
  return vec4(0.,1.,0.,0.)+.5*t*(vec4(-1.,0.,1.,0.)+
    t*(vec4(2.,-5.,4.,-1.)+t*vec4(-1.,3.,-3.,1.)));
}
vec4 pixelArt(ivec2 p,vec2 coord,vec2 footprint) {
  if (nativeView) footprint=abs(menuGrid.zw)*float(artScale);
  // Derive the sample and its weights from one scaled position.
  // GPU rounding can otherwise pair floor(coord) with a fraction
  // near one from the preceding source row at exact pixel boundaries.
  ivec2 origin=p-ivec2(floor(coord));
  vec2 position=coord*float(artScale)-.5;
  ivec2 texel=ivec2(floor(position));
  ivec2 base=origin*artScale+texel-1;
  vec2 t=position-vec2(texel);
  vec4 wx=artWeights(t.x,footprint.x), wy=artWeights(t.y,footprint.y);
  vec4 result=vec4(0.);
  int inset=artScale==1 && all(lessThanEqual(footprint,vec2(1.))) ? 1 : 0;
  for (int y=inset;y<4-inset;y++) {
    vec4 row=vec4(0.);
    for (int x=inset;x<4-inset;x++) {
      ivec2 at=base+ivec2(x,y);
      // The menu has no atlas gutters. Avoid sampling the side bars.
      if (nativeView) at=clamp(at,ivec2(0),ivec2(256,224)*artScale-1);
      vec4 c=texelFetch(art,at,0);
      if (artScale!=1) c=c.bgra;
      if (nativeView && !filtered) c.a=1.;
      // Interpolate in premultiplied alpha to avoid dark outlines.
      row+=vec4(c.rgb*c.a,c.a)*wx[x];
    }
    result+=row*wy[y];
  }
  if (result.a>0.) result.rgb/=result.a;
  return clamp(result,0.,1.);
}
int planes(int data,int shift) {
  int s = data >> shift;
  return (s & 1) | ((s >> 7) & 2);
}
int character(int attr, ivec2 pixel, int base, bool twoBit) {
  int row = (pixel.y & 7) ^ ((attr & 32768) != 0 ? 7 : 0);
  int bit = (pixel.x & 7) ^ ((attr & 16384) != 0 ? 0 : 7);
  int at = base + (attr & 1023) * (twoBit ? 8 : 16) + row;
  int ink = planes(readVRAM(at),bit);
  if (!twoBit) ink |= planes(readVRAM(at+8),bit) << 2;
  return ink == 0 ? 0 : ink + ((attr >> 10) & 7) * (twoBit ? 4 : 16);
}
// Negative indices mark artwork that shares terrain palette entries.
int surfaceInk(int attr, ivec2 pixel) {
  int index = attr & 1023;
  int ink = character(attr,pixel,0,false);
  bool spike = index >= 0x2c0 && index <= 0x2dc;
  // The spinning squares reuse both checker colors, even while stopped.
  bool spinner = index >= 0x300 && index <= 0x30d;
  bool railShadow = index >= 0x26e && index <= 0x27a && ink == 124;
  // Remove the painted line and shadow before compositing the two
  // playfield layers. Otherwise the old stair steps peek out below the tube.
  if (!nativeView && (ink == 127 || railShadow)) return 0;
  return spike || spinner || railShadow ? -ink : ink;
}
int surface(ivec2 pixel) {
  ivec2 cell = pixel >> 3;
  if (cell.x < 0 || cell.y < 0 || cell.y >= 1024) return 0;
  int first = readRAM(0x93b0+2*cell.y), last = readRAM(0x9bb0+2*cell.y);
  if (first >= last || cell.x < first || cell.x > last) return 0;
  int index = readRAM(0x8bb0+2*cell.y) + cell.x-first;
  if (index >= 0x3400) return 0;
  int a = readRAM(0x13000+index*2), b = readRAM(0x19800+index*2);
  int top = surfaceInk(a,pixel);
  if (top < 0 || (top != 0 && (a&8192) >= (b&8192))) return top;
  int bottom = surfaceInk(b,pixel);
  return bottom == 0 ? top : bottom;
}
float checkerAt(vec2 q) {
  ivec2 square = ivec2(floor(q));
  return float((square.x ^ square.y) & 1);
}
// Share a rotated 4x4 sample grid across both procedural patterns.
vec2 sampleOffset(int x,int y) {
  vec2 p = vec2(x,y) - 1.5;
  return (4.*p + vec2(p.y,-p.x))/16.;
}
// MSAA covers triangle edges. For color boundaries inside a triangle,
// measure the fraction of this screen pixel covered by light squares.
float checkerCoverage(vec2 q, vec2 dx, vec2 dy) {
  vec2 edge = .5 - abs(fract(q)-.5);
  if (!upscale && min(edge.x,edge.y) <= 1./32.) return 0.;
  if (!antialias || all(greaterThan(edge,.5*(abs(dx)+abs(dy))))) return checkerAt(q);

  float light = 0.;
  for (int y=0; y<4; ++y) for (int x=0; x<4; ++x) {
    vec2 offset = sampleOffset(x,y);
    light += checkerAt(q + dx*offset.x + dy*offset.y);
  }
  return light/16.;
}
float checkerCoverage(vec2 dx, vec2 dy) {
  return checkerCoverage(world.xy*2.+.5,dx,dy);
}
vec3 toSRGB(vec3 c) {
  return mix(12.92*c,1.055*pow(c,vec3(1./2.4))-.055,greaterThan(c,vec3(.0031308)));
}

vec2 towardCameraXY() {
  return vec2(rotation.y+rotation.x,rotation.y-rotation.x)*.70710678;
}

vec3 viewRay() {
  vec3 eye=vec3(towardCameraXY()*rotation.z,rotation.w);
  if (!perspective) return eye;
  return normalize(eye*${FOCAL_LENGTH/(32*Math.SQRT2)}/min(zoom,1.)+
    target*vec3(1.,1.,.40824829)-world);
}

// White Lambertian sun plus hemispherical ambient. The sun vector's
// length sets its intensity. Horizontal ground receives unit illumination.
float irradiance(vec3 n) {
  const vec3 sun=vec3(-1.24138495,-.64817079,.57902909);
  float ambient=.39576934+.02520156*n.z;
  return ambient+max(0.,dot(n,sun));
}

vec4 litMaterial(int base, vec3 n) {
  int i=base==115 ? 0 : base==120 ? 1 : base==123 ? 2 : base==125 ? 3 : base==67 ? 4 : 5;
  vec3 c=reflectance[i]*irradiance(n)*${exposure.toFixed(1)};
  vec3 mapped=c*(1.+${toe}*c)/(1.+c*(${mid}+${shoulder}*c));
  vec3 display=toSRGB(min(mapped,vec3(1.)));
  return vec4(round(brightness*display*255.)/255.,1.);
}


// A block spans one cell and one elevation step. The ROM uses aligned
// joints, one projected pixel wide and three high in the home view.
vec2 stoneUV(vec3 pos, vec3 n) {
  if (n.z < 0.) return pos.xy;
  return vec2(-dot(pos.xy,n.yx),pos.z*sqrt(6.));
}
vec2 mortarDistance(vec2 p, vec2 bounds) {
  // Straddle the same cell boundaries on the walls and underside. Only
  // the native wall raster puts its one-pixel joint entirely on one block.
  bool bottom = bounds.y < 0.;
  if (!upscale && !bottom) p.x -= 1./64.;
  vec2 gap = abs(p-floor(p+.5)) - 1./64.;
  if (bottom) return gap;
  float joint = floor(p.y+.5);
  float horizontal = joint > bounds.x && joint < bounds.y ? abs(p.y-joint)-1.5/16. : 1.;
  return vec2(gap.x,horizontal);
}
float mortarCoverage(vec2 p,vec2 dx,vec2 dy,vec2 bounds) {
  vec2 gap = mortarDistance(p,bounds);
  if (!antialias || all(greaterThan(abs(gap),.5*(abs(dx)+abs(dy)))))
    return min(gap.x,gap.y) <= 0. ? 1. : 0.;
  float mortar = 0.;
  for (int y=0; y<4; ++y) for (int x=0; x<4; ++x) {
    vec2 offset = sampleOffset(x,y);
    vec2 d = mortarDistance(p+dx*offset.x+dy*offset.y,bounds);
    mortar += min(d.x,d.y) <= 0. ? 1. : 0.;
  }
  return mortar/16.;
}
vec4 stoneColor(int base,vec3 n) {
  if (lighting) return litMaterial(base,n);

  // Keep the two cartridge faces exact. Use their palette spacing to
  // approximate the A+C lighting on faces hidden from the home camera.
  vec4 mid = rgb(base), dark = rgb(base+1);
  if (n.y < 0.) return mid;
  if (n.x > 0.) return dark;
  if (n.z < 0.) return clamp(dark+.125*(dark-mid),0.,1.);
  if (n.y > 0.) return mix(dark,mid,.25);
  return clamp(mid+.5*(mid-dark),0.,1.);
}

// Select a dark/light CGRAM pair from the triangle's upward normal.
// Each nonzero horizontal component is ±1/sqrt(7) or ±1/sqrt(8).
// The +U,-V ramp projects to a line at home. Give it the same colors
// as +U,+V, mirroring the two visible -U diagonals.
ivec2 checkerPalette(vec3 n) {
  if (lighting) return ivec2(115,120);
  ivec2 pair;
  if (abs(n.x) > .2 && abs(n.y) > .2)
    pair = n.x > 0. ? ivec2(59,60) : ivec2(61,62);
  else if (n.x > .2) pair = ivec2(114,119);
  else if (n.x < -.2) pair = ivec2(117,122);
  else if (abs(n.y) > .2) pair = ivec2(116,121);
  else pair = ivec2(115,120);
  return pair;
}

vec4 checkerColor(ivec2 pair,vec3 n,float coverage) {
  if (coverage == 0. || coverage == 1.) {
    int base = coverage == 1. ? pair.y : pair.x;
    return lighting ? litMaterial(base,n) : rgb(base);
  }
  vec4 dark = lighting ? litMaterial(pair.x,n) : rgb(pair.x);
  vec4 light = lighting ? litMaterial(pair.y,n) : rgb(pair.y);
  return mix(dark,light,coverage);
}

vec4 material(int ink,vec3 n,float coverage) {
  // Source pixels only identify the material. The pattern and lighting
  // both come from geometry. Bank 2 also carries a copy of the diagonal
  // colors on some tiles that mix course and obstacle artwork.
  int group = ink >> 4;
  int c = ink & 15;
  bool regular = (group == 3 || group == 7) && c >= 2 && c <= 10 && c != 6;
  bool diagonal = (group == 3 || group == 2) && c >= 11 && c <= 14;
  // A projected wall texel can straddle the rim. Only the wall mesh
  // draws stone, so the checker continues right up to the shared edge.
  bool stone = (ink >= 123 && ink <= 126) || (ink >= 39 && ink <= 42);
  // Keep printed markings and animated panels in their own palettes.
  if (!(regular || diagonal || stone || ink == 0)) return rgb(ink);
  return checkerColor(checkerPalette(n),n,coverage);
}
// Fine sand and grass marks in course coordinates. Integrate their
// silhouettes over a pixel and fade to the mean at a distance.
float speckle(vec2 p,float pixel,bool grass) {
  vec2 id=floor(p);
  vec3 h=fract(id.xyx*vec3(.1031,.1030,.0973));
  h+=dot(h,h.yzx+33.33);
  vec3 rnd=fract((h.xxy+h.yzz)*h.zyx);
  vec2 q=fract(p)-.5-.42*(rnd.xy-.5);
  q.x+=q.y*(rnd.y-.5);
  float d=grass ? abs(q.x)*1.3+abs(q.y)*.8 : length(q*vec2(1.,1.3));
  float r=.16+.16*rnd.x;
  float aa=antialias ? max(.5*pixel,.001) : .001;
  float amount=1.-smoothstep(r-aa,r+aa,d);
  return (rnd.z<.5 ? amount : -amount)*(1.-smoothstep(.45,1.3,pixel));
}
vec4 grain(bool grass,vec2 dx,vec2 dy) {
  float density=grass ? 23. : 26.;
  vec2 p=world.xy*density;
  float pixel=max(length(dx),length(dy))*density;
  float fleck=speckle(p,pixel,grass);
  if (!grass) fleck+=.8*speckle(mat2(1.2,.7,-.7,1.2)*p,pixel*1.39,false);
  vec4 mid=rgb(grass ? 98 : 86);
  vec4 a=rgb(grass ? 97 : 87), b=rgb(grass ? 99 : 85);
  return mix(mid,fleck>0. ? a : b,min(1.,abs(fleck)));
}

// Bend each submerged checker edge along its length. The wave vanishes
// at shared corners and follows the course axes even when the camera turns.
vec2 ripple(vec2 xy,float strength) {
  return sin(6.2831853*(2.*xy.yx+.5))*(water.y*strength/32.);
}
vec2 poolOffset(vec3 n) {
  if (n.z<0.) n=-n;
  // Mirror the ripple on the long banks and taper it at the waterline.
  float bend=n.x-n.y>.2 ? .35 : -.35;
  float height=world.z*sqrt(6.);
  float rise=height-floor(height+1./16.);
  float bank=smoothstep(0.,.16,rise);
  float wet=1.-smoothstep(.7,.875,rise);
  return ripple(world.xy,mix(-.35,bend,bank)*wet);
}
vec4 pool(int ink,vec3 dx,vec3 dy) {
  if (water.x==0.) discard;
  vec3 n=normalize(cross(dx,dy));
  if (n.z<0.) n=-n;
  vec2 q=(world.xy+poolOffset(n))*2.+.5;
  // Refract the same equal-sized grid as the dry floor. The cartridge
  // has a brighter bank color. Accurate Lighting shades one pair by normal.
  float coverage=checkerCoverage(q,dFdx(q),dFdy(q));
  ivec2 pair=ivec2(67,lighting || ink==130 ? 71 : 70);
  if (water.x<1.) {
    // One binary threshold per 2x2 display pixels. Offset each mask tile
    // to avoid repeating the same pattern across large viewports.
    ivec2 pixel=ivec2(gl_FragCoord.xy)/2;
    ivec2 size=textureSize(dissolve,0), block=pixel/size;
    pixel+=block.x*ivec2(137,79)+block.y*ivec2(283,151);
    if (texelFetch(dissolve,pixel%size,0).r>=water.x) discard;
  }
  return checkerColor(pair,n,coverage);
}

// Sample the same wave in course coordinates, then project the
// displacement back into the packed sprite's native pixel grid.
vec2 underwaterUV() {
  vec2 forward=towardCameraXY(), right=vec2(-forward.y,forward.x);
  float pitch=max(rotation.w,.25);
  float unit=32.*sqrt(2.);
  vec2 xy=world.xy+(right*submerged.x+forward*submerged.y/pitch)/unit;
  float depth=submerged.z*18.4752086*rotation.z+submerged.y;
  vec2 shift=ripple(xy,-.35*water.x*smoothstep(0.,3.,depth))*unit;
  return uv+vec2(dot(right,shift),pitch*dot(forward,shift));
}

// Keep the cartridge's cream center and darker sides as the view turns.
// Use yaw alone so the glint survives an overhead view. The small inset
// keeps the dark outline visible right up to the point of each spike.
vec4 spikeColor(vec3 dx,vec3 dy) {
  vec2 radial=fract(world.xy*4.)-.5;
  float r=length(radial);
  float facing=dot(radial,towardCameraXY());
  float aa=max(.0001,2.*max(length(dx.xy),length(dy.xy)));
  float gold=smoothstep(-aa,aa,facing-.3*r-.035);
  float shine=smoothstep(-aa,aa,facing-.69*r-.015);
  return mix(rgb(114),mix(rgb(119),rgb(122),shine),gold);
}

vec4 courseArt(int ink,vec3 dx,vec3 dy) {
  // WARP exits share ink 109 with the segmented pointer and boost.
  if (ink==136) return surfaceColor(109);
  // The projected part of the WARP and vent shadows transmits the
  // plate color. The sides of the raised print stay solid.
  if (ink>=137 && ink<=139)
    return mix(surfaceColor(ink==137 ? 111 : ink==138 ? 109 : 106),surfaceColor(101),.78);
  if (ink>=107 && ink<=110) return rgb(ink);
  // The rotating disc is cut from the floor. All other obstacles keep
  // their own live cartridge palette in either lighting mode.
  if (lighting && (ink==115 || ink==120)) return litMaterial(ink,vec3(0.,0.,1.));
  // Keep the lighter chevron face distinct from the grass as the palette changes.
  if (ink==132) return mix(rgb(98),rgb(99),.25);
  if (ink==133) return spikeColor(dx,dy);
  if (ink==134 || ink==135) {
    // Measure along and across the diagonal from the nearest trampoline
    // tie. The two flat stripes curve apart and fade at constant width.
    vec2 v=32.*abs(world.xy-round(world.xy));
    float d=v.x+v.y, x=abs(v.x-v.y);
    float center=.05*d+.029*d*d;
    vec2 delta=abs(dx.xy)+abs(dy.xy);
    float aa=max(.05,16.*(delta.x+delta.y));
    float stripe=1.-smoothstep(1.09-aa,1.09+aa,abs(x-center));
    float fade=1.-smoothstep(5.,12.4,length(vec2(x,d)));
    int base=81+(ink-134);
    return mix(rgb(base),rgb(base+1),stripe*fade);
  }
  if (ink<128 || ink>131) return surfaceColor(ink);
  if (ink<=129) return grain(ink==129,dx.xy,dy.xy);
  return pool(ink,dx,dy);
}

// Measure in the 3D surface itself. Intersecting a sphere centered on
// the floor with a ramp gives a true circle in the plane of the ramp.
// At a crease both faces evaluate the same distance along the seam.
float disc(vec3 delta,float radius,vec3 dx,vec3 dy) {
  float r=radius/(32.*sqrt(2.));
  float distance2=dot(delta,delta);
  // A nearly edge-on surface can span many world units in a pixel.
  // Keep its derivative from darkening unrelated parts of the course.
  if (distance2>4.*r*r) return 0.;
  if (!antialias) return float(distance2<r*r);
  // Half the screen-pixel footprint of squared distance. Use world
  // derivatives so adjacent cells may have different shadow centers.
  float extent=abs(dot(delta,dx))+abs(dot(delta,dy));
  return clamp(.5+.5*(r*r-distance2)/max(extent,.000001),0.,1.);
}
float movingDisc(vec3 receiver,vec3 scale,vec3 dx,vec3 dy,int wallEdge,vec4 caster,vec2 projection) {
  int mask=int(projection.y);
  if (mask!=0) {
    if ((mask & wallEdge)!=0) return 0.;
    if (wallEdge==0) {
      ivec2 d=ivec2(floor(world.xy)-floor(caster.xy));
      if (any(greaterThan(abs(d),ivec2(1)))) return 0.;
      if ((mask & (1<<(8+d.x+3*d.y)))!=0) return 0.;
    }
  }
  vec3 delta=receiver-caster.xyz*scale;
  if (projection.x>0. && world.z<=projection.x*.40824829) delta.z=0.;
  else if (pass==1 && face>0) return 0.;
  return disc(delta,caster.w,dx,dy);
}
float playerShade(vec3 receiver,vec3 scale,vec3 dx,vec3 dy,int wallEdge) {
  float a=movingDisc(receiver,scale,dx,dy,wallEdge,vec4(playerShadows[0],7.),playerProjection.xy);
  float b=movingDisc(receiver,scale,dx,dy,wallEdge,vec4(playerShadows[1],7.),playerProjection.zw);
  return max(a,b);
}
const vec3 shadowScale=vec3(1.,1.,.40824829);
vec4 discShadow(vec4 base,float coverage,bool wall) {
  // HD discs share one neutral shadow, independent of sprite palettes.
  // In SD only the tree projects a disc. Keep its original ink.
  vec4 ink=upscale ? vec4(0.,0.,0.,1.) : rgb(225);
  return mix(base,ink,(wall ? .56 : .78)*coverage);
}
vec4 groundShadows(vec4 base,vec3 dx,vec3 dy) {
  vec3 scale=shadowScale;
  bool wall=pass==1 && face>0;
  // At an outside wall only the solid side has a shadow cell.
  vec2 lookup=world.xy;
  int wallEdge=0;
  if (wall) {
    vec2 outward=round(normalize(cross(dx,dy)).xy)*(gl_FrontFacing ? 1. : -1.);
    lookup-=outward*.0001;
    // Bits follow the clockwise edge order in buildRails.
    wallEdge=outward.y<0. ? 1 : outward.x>0. ? 2 : outward.y>0. ? 4 : 8;
  }
  ivec2 cell=ivec2(floor(lookup));
  int index=cell.x+courseWidth*cell.y;
  // The bevel is terrain, the pit is obstacle geometry. Use the same
  // vertical projection on both sides of their shared edge.
  // Elsewhere retain the 3D distance so circles stay round on ramps.
  bool pit=upscale && (pass==5 || (pass==1 && face==0)) &&
           ((readRAM(0x8390+index) >> (8*(index&1))) & 255)==5;
  vec3 receiver=world;
  if (pass==5 && (tile==130 || tile==131)) {
    vec3 n=normalize(cross(dx,dy));
    vec2 shift=poolOffset(n)*water.x;
    receiver.xy+=shift;
    receiver.z-=dot(n.xy,shift)/n.z;
  }
  if (pit) {
    receiver.z=0.;
    scale.z=0.;
  }
  vec4 mark=texelFetch(shadowCells,ivec2(index&63,(index>>6)&31),0);
  float shade=pass==6 ? 0. : playerShade(receiver,scale,dx,dy,wallEdge);
  for (int i=int(mark.z);i<int(mark.w);i++) {
    vec4 dotShadow=texelFetch(shadowCells,ivec2(i,32),0);
    vec4 projection=texelFetch(shadowCells,ivec2(i,33),0);
    float coverage=movingDisc(receiver,scale,dx,dy,wallEdge,dotShadow,projection.xy);
    shade=max(shade,coverage*(1.-projection.w));
  }
  // A guide dot on a flyer shadow belongs to the same silhouette.
  // Combine coverage before blending so overlaps never darken twice.
  if (mark.y>0.) {
    vec3 center=vec3(vec2(cell)+.5,mark.x)*scale;
    shade=max(shade,disc(receiver-center,mark.y,dx,dy));
  }
  // The light grazes a vertical face. Keep the brickwork visible.
  return discShadow(base,shade,wall);
}

// For each visible floor pixel store h = dot(slope,uv) + base. Course
// slopes are integral in elevation steps per cell. Bias the signed
// intercept into two bytes at 1/32 step precision. Reserve a zero first
// byte for vertical planes and surfaces without a support plane.
vec4 supportPlane(int surfaceFace) {
  vec3 n=normalize(cross(dFdx(world),dFdy(world)));
  // A billboard can extend through the wall beside its pivot. Store
  // the grid plane and which side faces the eye. Only course walls
  // qualify, never the bore of the cup or the inside of a recess.
  if (surfaceFace>0 && abs(n.z)<.001) {
    int axis=abs(n.x)>.999 ? 0 : 1;
    float edge=round(world[axis]);
    if (abs(n[axis])>.999 && abs(world[axis]-edge)<.001) {
      // Pack the span along the wall alongside the normal's sign.
      float start=floor(world[1-axis]);
      float top=float(surfaceFace&255);
      return vec4(0.,2.*top+float(axis),edge,2.*start+float(n[axis]>0.))/255.;
    }
  }
  if (n.z<.8) return vec4(0.);
  vec2 slope=round(-n.xy*sqrt(6.)/n.z);
  float base=32768.+round(32.*(world.z*sqrt(6.)-dot(slope,world.xy)));
  return vec4(slope+2.,mod(base,256.),floor(base/256.))/255.;
}

bool obstructed(int spriteFace) {
  ivec2 p=ivec2(gl_FragCoord.xy);
  float depth=texelFetch(sceneDepth,p,0).r;
  if (depth==1.) return false;
  bool behind=gl_FragCoord.z>depth+.00000006;
  // A sinking player and flat markings retain their normal depth test.
  if (spriteFace!=0 && spriteFace!=-3 && spriteFace!=-1) return behind;
  vec4 plane=round(255.*texelFetch(scenePlane,p,0));
  // Resolve a wall before applying the foot bias. Otherwise the same
  // sprite would bleed through the near side when the camera reverses.
  if (plane.x==0. && plane.y>0.) {
    int axis=int(plane.y)&1;
    float side=(world[axis]-plane.z)*(2.*mod(plane.w,2.)-1.);
    if (side>=0.) return false;
    // At the crest of an uphill grade the foot is slightly below
    // the top edge. Allow one step per cell plus native rounding.
    float top=floor(plane.y*.5);
    if (side>=-.25 && world.z*sqrt(6.)>=top+side-.0625) return false;
    // A billboard rounding a corner may be behind the extension of
    // one face while already in front of the perpendicular face.
    float along=world[1-axis]-floor(plane.w*.5);
    float beyond=along-clamp(along,0.,1.);
    return side<-.3 || beyond*towardCameraXY()[1-axis]<=0.;
  }
  if (!behind) return false;
  if (plane.x==0. || spriteFace==-1) return true;
  float base=(plane.z+256.*plane.w-32768.)/32.;
  float height=dot(plane.xy-2.,world.xy)+base;
  return abs(height-world.z*sqrt(6.))>.125;
}

void main(){
  if (pass == 4 || pass == 9) {
    color=supportPlane(pass == 4 ? face : 0);
    return;
  }
  ivec2 p = ivec2(floor(uv));
  vec2 footprint=fwidth(uv)*float(artScale);
  if (pass == 7 || pass == 8) {
    // Markers occlude sprites but never act as their supporting floor.
    color=pass==7 ? mix(rgb(face),rgb(face+1),uv.x) : vec4(0.);
  } else if (pass == 6) {
    // Mix onto transparent black for a premultiplied shadow at floor level.
    color=groundShadows(vec4(0.),dFdx(world),dFdy(world));
  } else if (pass == 5) {
    vec3 dx=dFdx(world), dy=dFdy(world);
    // Conveyor end caps face into the recess. Never paint the back
    // of a biased cap over the outside of a cliff.
    if (tile==69 && (face&0x100)!=0 && !gl_FrontFacing) discard;
    // Keep the possible discard in courseArt out of function arguments.
    // ANGLE's D3D11 shader compiler can fail on the nested expression.
    color=courseArt(tile,dx,dy);
    // On shallow obstacles cast the player's shadow onto the actual bed,
    // lip and chevrons. Pass 6 keeps the other shadows at course height.
    if ((face&0x10000)!=0) color=discShadow(color,playerShade(world,shadowScale,dx,dy,0),false);
    else color=groundShadows(color,dx,dy);
  } else if (pass == 0) {
    if (nativeView) {
      // Preserve only the native underlay outside the mesh (incl. edge
      // pixels that extend beyond the geometric silhouette).
      // Center the filter grid on the physical viewport. Interpolating
      // over different triangle widths can round edge coverage differently.
      vec2 coord=vec2(128.,112.)+(gl_FragCoord.xy-menuGrid.xy)*menuGrid.zw;
      if (upscale) p=ivec2(floor(coord));
      if (p.x<0 || p.x>=256) color=vec4(0.,0.,0.,1.);
      else color=upscale ? pixelArt(p,coord,footprint) : texelFetch(video,p,0);
      if (filtered) {
        // Invert the course card's fixed orthographic projection.
        vec2 d=(coord+vec2(sky)-vec2(120.,135.))/vec2(32.,16.);
        vec2 q=vec2(d.x+d.y,d.x-d.y)+.5;
        float light=checkerCoverage(q,dFdx(q),dFdy(q));
        color=mix(mix(rgb(115),rgb(120),light),color,color.a);
        color.a=1.;
      }
    } else {
      ivec2 q=(p+sky)&255;
      if (filtered) {
        color=pixelArt(q+2,uv,footprint);
        return;
      }
      int attr=readRAM(0xdadc + 2*((q.x>>3)+32*(q.y>>3)));
      color=rgb(character(attr,q,0x4000,true));
    }
  } else if (pass == 1) {
    int wallTop=face;
    if (wallTop == -3) {
      color=surfaceColor(127);
      return;
    }
    if (wallTop == -2) {
      // Match ink 124's mean luma over the two flat checks. The black
      // overlay scales all channels equally in the RGB8 blend buffer.
      const vec3 luma=vec3(.2126,.7152,.0722);
      vec3 floorMean=(rgb(115).rgb+rgb(120).rgb)*.5;
      float transmission=dot(rgb(124).rgb,luma)/max(dot(floorMean,luma),.0001);
      // The arena's red underside is brighter than its dark checker.
      // Use the mean black shadow opacity of the eight green-rail courses.
      float opacity=readRAM(0xabb2)==184 ? .616 : clamp(1.-transmission,0.,1.);
      color=vec4(0.,0.,0.,opacity);
      return;
    }
    vec3 dx=dFdx(world), dy=dFdy(world);
    vec3 normal=normalize(cross(dx,dy));
    if (wallTop<=-240) {
      if (wallTop==-240) {
        // The shaft falls into darkness just below the rim.
        float depth=cup.z-world.z*sqrt(6.);
        vec2 inward=normalize(cup.xy-world.xy);
        float light=.26+.12*dot(inward,vec2(-.8,.6));
        color=mix(rgb(241),rgb(242),light*(1.-smoothstep(0.,.65,depth)));
      } else if (wallTop==-241) color=rgb(241);
      else {
        color=rgb(-wallTop);
        if (cup.w<1.) {
          if (normal.z<0.) normal=-normal;
          vec4 floorColor=material(0,normal,checkerCoverage(2.*dx.xy,2.*dy.xy));
          color=mix(floorColor,color,cup.w);
        }
        color=groundShadows(color,dx,dy);
      }
      return;
    }
    if (wallTop<=-4) {
      // The impact expands along the rail. Its bright core faces the
      // viewer and the curved silhouette keeps the gold outer color.
      int phase=(-wallTop-4)&3, axis=(-wallTop-4)>>2;
      vec3 along=axis==0 ? vec3(1.,0.,0.) : axis==1 ? vec3(0.,1.,0.) :
        normalize(vec3(1.,axis==2 ? 1. : -1.,0.));
      vec3 eye=viewRay();
      vec3 across=eye-dot(eye,along)*along;
      float core=smoothstep(.72,.95,abs(dot(normal,across))/max(length(across),.001));
      int next=min(3,phase+1);
      vec4 edge=mix(rgb(178+phase),rgb(178+next),uv.x);
      vec4 center=mix(rgb(min(182,179+2*phase)),rgb(min(182,179+2*next)),uv.x);
      color=mix(edge,center,core);
      return;
    }
    if (wallTop != 0) {
      // The winding points out of the solid. Preserve that direction
      // even when looking at a triangle from behind.
      vec3 n = wallTop < 0 ? vec3(0.,0.,-1.) : round(gl_FrontFacing ? normal : -normal);
      vec2 bounds = wallTop < 0 ? vec2(-1.) : vec2(wallTop>>9,wallTop&255);
      float mortar = mortarCoverage(stoneUV(world,n),stoneUV(dx,n),stoneUV(dy,n),bounds);
      color = mix(stoneColor(123,n),stoneColor(125,n),mortar);
      if (upscale && wallTop>0) color=groundShadows(color,dx,dy);
      return;
    }
    if (normal.z < 0.) normal = -normal;
    // The edge-on ramp has no source texels. Sampling its projected
    // line would stretch a neighboring surface across the whole face.
    int ink = upscale || (normal.x < -.2 && normal.y > .2) ? 0 : surface(p);
    if (ink<0) color=lighting && (ink==-115 || ink==-120) ? litMaterial(-ink,normal) : rgb(-ink);
    else color=material(ink,normal,checkerCoverage(2.*dx.xy,2.*dy.xy));
    // The boss arena's launch strip uses a single bright palette ink.
    if (readRAM(0xabb2)==184 && world.y<5.) color=rgb(118);
    if (!nativeView) color=groundShadows(color,dx,dy);
  } else if (pass == 2) {
    // OB, rescue and loss-of-life animations stay in front of the course.
    if (face!=1 && face!=-5 && obstructed(face)) discard;
    if (filtered) {
      vec2 coord=uv;
      if (submerged.z>0.) {
        coord=underwaterUV();
        if (any(lessThan(coord,vec2(-1.))) ||
            any(greaterThan(coord,vec2(size&511,size>>9)+1.))) discard;
        p=ivec2(floor(coord));
      }
      color=pixelArt(ivec2(tile&511,tile>>9)+p,coord,footprint);
      if (color.a<.005) discard;
      if (cupDrop>0.) color.rgb=mix(color.rgb,rgb(241).rgb,.8*smoothstep(.565,.82,cupDrop));
      return;
    }
    ivec2 local = clamp(ivec2(floor(uv)),ivec2(0),ivec2(size-1));
    if ((tile&16384)!=0) local.x=size-1-local.x;
    if ((tile&32768)!=0) local.y=size-1-local.y;
    int address=(tile&256) | (((tile&240)+16*(local.y>>3))&240) | ((tile+(local.x>>3))&15);
    int ink = character(address,local,spriteBase,false);
    if (ink==0) discard;
    // The two mirrored root tiles share black ink between the trunk
    // outline and its painted shadow. Keep the outline on the sprite.
    if (face==-3 && (tile&0x3fff)==0x3d2c && ink==1) {
      const int edge[10]=int[10](10,10,11,11,11,10,9,7,6,0);
      if (local.y>=4 && local.y<=13 && local.x>=edge[local.y-4]) discard;
    }
    color=rgb(128 + ((tile>>9)&7)*16 + ink);
    if ((tile&65536)!=0) color.a=.78;
    // Leave a trace of the sprite's color until the cartridge removes
    // it. The short fade follows the same drop from every camera angle.
    if (cupDrop>0.) color=mix(color,rgb(241),.8*smoothstep(.565,.82,cupDrop));
  } else {
    if (filtered) {
      // HD already combines the HUD and BG3 at the current view width.
      color=pixelArt(ivec2(2+int((viewWidth-256.)*.5),262)+p,uv,footprint);
      return;
    }
    // Top-corner two-player score columns are part of BG3. Leave
    // centered messages and the full status panel on their native grid.
    int gutter=int((viewWidth-256.)*.5);
    bool outside=p.x<0 || p.x>=256;
    if (outside) p.x+=p.x<0 ? gutter : -gutter;
    if (p.x<0 || p.x>=256) discard;
    uint hud=texelFetch(overlay,p,0).r;
    if (hud==0u || (gutter>0 && (hud==2u)!=outside)) discard;
    color=texelFetch(video,p,0);
  }
}`
