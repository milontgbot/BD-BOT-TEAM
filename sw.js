const V='milon-v1',F=['./','index.html','manifest.json'];
self.addEventListener('install',e=>e.waitUntil(caches.open(V).then(c=>c.addAll(F))));
self.addEventListener('fetch',e=>{if(e.request.url.includes('api.github.com'))return;
e.respondWith(fetch(e.request).catch(()=>caches.match(e.request)))});
