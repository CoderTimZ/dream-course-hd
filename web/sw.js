// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
// The server and static build supply their respective player files.
const scope=self.registration.scope
const cacheName='dream-course-hd:'+scope
const urls=new Set(PLAYER_FILES.map(name=>new URL(name,scope).href))
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(cacheName).then(cache=>cache.addAll([...urls])))
})
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()))

// Prefer the live site after deployments. Never cache arbitrary URLs,
// invitation links, user files or Netplay traffic.
self.addEventListener('fetch',event=>{
  const {request}=event
  if (request.method!=='GET') return
  const url=request.url===scope+'index.html' ? scope : request.url
  if (!urls.has(url)) return
  event.respondWith((async()=>{
    const cache=await caches.open(cacheName)
    let response
    try { response=await fetch(request) }
    catch(error) { return await cache.match(url) ?? Promise.reject(error) }
    if (response.ok) event.waitUntil(cache.put(url,response.clone()).catch(()=>{}))
    return response
  })())
})
