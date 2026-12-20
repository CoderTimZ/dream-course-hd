// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
// Store a verified cartridge separately from battery saves. IndexedDB also
// works in browsers that disable the Cache API for local HTML files.
export async function cartridge(action, bytes) {
  const db = await new Promise((resolve,reject) => {
    const request = indexedDB.open('dream-course-hd',1)
    request.onupgradeneeded = () => request.result.createObjectStore('cartridges')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise((resolve,reject) => {
      const tx = db.transaction('cartridges',action==='read' ? 'readonly' : 'readwrite')
      const store = tx.objectStore('cartridges')
      const request = action==='read' ? store.get('us') :
        action==='forget' ? store.delete('us') : store.put(bytes,'us')
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}
