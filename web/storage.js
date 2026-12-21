// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
// Store a verified cartridge separately from battery saves. IndexedDB also
// works in browsers that disable the Cache API for local HTML files.
let database
export async function cartridge(action, bytes, key='us') {
  // Keep the connection ready so pagehide can enqueue a final snapshot
  // synchronously, without waiting for another database open.
  const db = database ?? await new Promise((resolve,reject) => {
    const request = indexedDB.open('dream-course-hd',1)
    request.onupgradeneeded = () => request.result.createObjectStore('cartridges')
    request.onsuccess = () => {
      database=request.result
      database.onversionchange=()=>{ database.close(); database=null }
      database.onclose=()=>{ database=null }
      resolve(database)
    }
    request.onerror = () => reject(request.error)
  })
  return new Promise((resolve,reject) => {
    const tx = db.transaction('cartridges',action==='read' ? 'readonly' : 'readwrite')
    const store = tx.objectStore('cartridges')
    const request = action==='read' ? store.get(key) :
      action==='forget' ? store.delete(key) : store.put(bytes,key)
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error)
    if (action!=='read') tx.commit?.()
  })
}

// Changing the core's snapshot format only invalidates resume points.
// The cartridge and the player's battery save have independent lifetimes.
const resumeKey=game=>'resume-snes9x-0.3.1:'+game.digest
export function checkpoint(game) {
  const bytes=game.saveState()
  if (!bytes) return Promise.reject(Error('Could not capture the game.'))
  return cartridge('save',bytes,resumeKey(game))
}

export async function resume(game,reset) {
  const key=resumeKey(game)
  if (reset) {
    await cartridge('forget',null,key)
    return false
  }
  const bytes=await cartridge('read',null,key)
  if (!(bytes instanceof Uint8Array)) return false
  // Netplay may have advanced the original host's battery since this save.
  const battery=game.sram.slice()
  const initial=game.saveState()
  if (!initial || bytes.length!==initial.length) return false
  if (!game.loadState(bytes)) {
    game.loadState(initial)
    return false
  }
  game.sram.set(battery)
  game.step() // Rebuild the displayed frame and the renderer's RAM mirrors.
  return true
}
