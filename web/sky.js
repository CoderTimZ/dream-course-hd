// A small pixel-art night sky, entirely outside the game's framebuffer.
export function paintSky(canvas) {
  const step = innerWidth < 700 ? 2 : 3
  const w = canvas.width = Math.ceil(innerWidth / step)
  const h = canvas.height = Math.ceil(innerHeight / step)
  const ctx = canvas.getContext('2d')
  let seed = 831
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647
  function block(x,y,width,height,color) {
    ctx.fillStyle = color
    ctx.fillRect(Math.floor(x),Math.floor(y),width,height)
  }
  const white = ['#dedcff','#938dda','#8782d1','#57508e','#423875']
  for (let i = 0; i < w*h/490; ++i) {
    const x = rand()*w, y = rand()*h
    block(x,y,1,1,white[Math.floor(rand()*5)])
  }
  function sparkle(x,y,c) {
    block(x-2,y,5,1,c)
    block(x,y-3,1,7,c)
    block(x-1,y-1,3,3,c)
    block(x,y-1,1,3,'#fffde5')
  }
  for (const [x,y] of [[.06,.21],[.18,.46],[.095,.72],[.88,.32],[.95,.54],[.81,.65]]) {
    sparkle(x*w,y*h,rand()>.5?'#ffe08a':'#b4acff')
  }

  // Stepped cloud banks with a two-pixel rim of sunset light.
  for (let i=0; i<3; ++i) {
    const tone = ['#6556a5','#524792','#383475'][i]
    const rim = ['#9d83d4','#7864b4','#595194'][i]
    const line = new Float32Array(w)
    for (let x=-20;x<w+28;) {
      const radius = 11 + rand()*23
      const d = Math.abs((x-w/2)/w)*2
      const altitude = (d**3)*h*.14 + h*.06 - i*12 + rand()*12
      for (let k=-Math.floor(radius); k<=radius;k++) {
        if (x+k<0 || x+k>=w) continue
        line[x+k]=Math.max(line[x+k],altitude+.7*Math.sqrt(radius*radius-k*k))
      }
      x+=Math.floor(radius*(.9+rand()*.6))
    }
    for (let x=0;x<w;x+=2) {
      const y=h-2*Math.round(line[x]/2)
      block(x,y,2,2,rim)
      block(x,y+2,2,h,tone)
      if (rand()<.15) block(x,y+5+Math.floor(rand()*3),2,1,rim)
    }
  }
}
