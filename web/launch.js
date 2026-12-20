// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
// Controller replay fixture for the first-hole tests.
const intro = [
  [320,8], [500,8], [700,8], [900,256], [1100,256],
  [1120,32,45], [1180,128,30], [1300,256], [1600,256], [1900,256], [2700,256],
]
export function introInput(frame) {
  for (const [start,pad,length=2] of intro)
    if (frame >= start && frame < start + length) return pad
  return 0
}

export async function advance(game) {
  const last = 620
  for (let frame=0; frame<=last; ++frame) {
    game.step(0,0,frame !== last)
    if (frame % 150 === 149) await new Promise(resolve => setTimeout(resolve,0))
  }
}
