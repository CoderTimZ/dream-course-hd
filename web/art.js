// Pack original pixel art at native resolution. The filter needs neighbors
// on both sides of OBJ tile seams, including across mirrored pieces.
export const atlasWidth=512
export const atlasHeight=1024
export const spriteRow=488
const stride=atlasWidth
const pad=2
const rootEdge=[10,10,11,11,11,10,9,7,6,0]

export class ArtAtlas {
  pixels=new Uint32Array(stride*atlasHeight)

  background({ram,vram,frame},palette,mask) {
    const video=new Uint32Array(frame.buffer,frame.byteOffset,256*224)
    // Clean BG3 wraps in both axes. A two-pixel gutter lets the same
    // neighborhood lookup work at the edges of the sky and each sprite.
    for(let y=0;y<256;y++) {
      const start=(y+pad)*stride+pad
      for(let x=0;x<256;x+=8) {
        const p=0xdadc+((y>>3)*32+(x>>3))*2
        const attr=ram[p]|ram[p+1]<<8
        const row=(y&7)^(attr&32768 ? 7 : 0)
        const at=0x8000+(attr&1023)*16+row*2
        const lo=vram[at], hi=vram[at+1], base=(attr>>10&7)*4
        for(let j=0;j<8;j++) {
          const bit=attr&16384 ? j : 7-j
          const ink=(lo>>bit&1)|(hi>>bit&1)<<1
          this.pixels[start+x+j]=palette[ink ? base+ink : 0]
        }
      }
      this.pixels.copyWithin(start-2,start+254,start+256)
      this.pixels.copyWithin(start+256,start,start+2)
    }
    this.pixels.copyWithin(0,256*stride,258*stride)
    this.pixels.copyWithin(258*stride,2*stride,4*stride)
    for(let i=0;i<mask.length;i++)
      this.pixels[(262+(i>>8))*stride+pad+(i&255)]=mask[i] ? video[i] : 0
  }

  pack(pieces,vram,base,palette) {
    const out=[]
    let x=0,y=spriteRow,line=0
    for(let i=0;i<pieces.length;) {
      const [u,v,z,face]=pieces.subarray(i,i+4)
      let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity,j=i
      while(j<pieces.length && pieces[j]===u && pieces[j+1]===v &&
          pieces[j+2]===z && pieces[j+3]===face) {
        const dx=pieces[j+4],dy=pieces[j+5],size=pieces[j+7]
        const l=Math.min(left,dx),t=Math.min(top,dy)
        const r=Math.max(right,dx+size),b=Math.max(bottom,dy+size)
        if(r-l>128 || b-t>128) break
        left=l; top=t; right=r; bottom=b
        j+=8
      }
      const w=right-left,h=bottom-top
      if(x+w+4>stride) { y+=line; line=x=0 }
      if(y+h+4>atlasHeight) return null
      const origin=(y+pad)*stride+x+pad
      for(let row=-pad;row<h+pad;row++) {
        const at=origin+row*stride
        this.pixels.fill(0,at-pad,at+w+pad)
      }
      for(;i<j;i+=8) {
        const tile=pieces[i+6],size=pieces[i+7],inkBase=128+(tile>>9&7)*16
        const dest=origin+pieces[i+4]-left+(pieces[i+5]-top)*stride
        for(let row=0;row<size;row++) {
          const sy=tile&32768 ? size-1-row : row
          for(let col=0;col<size;col+=8) {
            const id=(tile&256)|((tile&240)+16*(sy>>3)&240)|((tile+(col>>3))&15)
            const at=(base+32*id+2*(sy&7))&65535
            const a=vram[at],b=vram[at+1],c=vram[at+16],d=vram[at+17]
            for(let bit=0;bit<8;bit++) {
              const ink=(a>>bit&1)|(b>>bit&1)<<1|(c>>bit&1)<<2|(d>>bit&1)<<3
              if(!ink) continue
              const sx=col+7-bit
              if(face===-3 && (tile&0x3fff)===0x3d2c && ink===1 && sx>=rootEdge[sy-4]) continue
              this.pixels[dest+row*stride+(tile&16384 ? size-1-sx : sx)]=palette[inkBase+ink]
            }
          }
        }
      }
      out.push(u,v,z,face,left,top,origin,w+stride*h)
      x+=w+4
      line=Math.max(line,h+4)
    }
    this.rows=y+line
    return new Float32Array(out)
  }
}
