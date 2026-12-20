// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
// Draw the credits-style sky once per layout, outside the game's pixel grid.
export function paintSky(canvas) {
  const w = innerWidth, h = innerHeight
  const width = Math.round(w * devicePixelRatio), height = Math.round(h * devicePixelRatio)
  if (canvas.width===width && canvas.height===height) return
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  ctx.scale(canvas.width/w, canvas.height/h)
  ctx.fillStyle = '#000010'
  ctx.fillRect(0,0,w,h)

  // A seeded band of blue stardust rising from the lower left.
  let seed = 831
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647
  for (let i=0; i<150; i++) {
    const t = rand()
    const x = w*t, y = h*(.91-.86*t+(rand()-rand())*.27)
    const r = (.04+.17*rand())*Math.min(w,h)
    const glow = ctx.createRadialGradient(x,y,0,x,y,r)
    glow.addColorStop(0,'#1826a029')
    glow.addColorStop(1,'#10177b00')
    ctx.fillStyle = glow
    ctx.fillRect(x-r,y-r,2*r,2*r)
  }
  const colors = ['#494fa6','#7377d3','#8aa1ff','#b7c7ff','#fffde6']
  for (let i=0; i<w*h/600; i++) {
    const x=rand()*w, y=rand()*h
    const band = Math.abs(y/h+.86*x/w-.91)
    if (band>.18 && rand()>.3) continue
    ctx.fillStyle = colors[Math.floor(rand()*colors.length)]
    ctx.beginPath()
    ctx.arc(x,y,.35+rand()**4*1.05,0,Math.PI*2)
    ctx.fill()
  }
}
