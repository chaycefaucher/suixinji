const CACHE_NAME = 'suixinji-v2.9';
const STATIC_ASSETS = [
  './',
  './index.html',
  './styles.css?v=2.9',
  './writing.js?v=2.9',
  './recovery.js?v=2.9',
  './github-sync.js?v=2.9',
  './blog-vault.js?v=2.9',
  './doc-export.js?v=2.9',
  './library.js?v=2.9',
  './research.js?v=2.9',
  './sprout.js?v=2.9',
  './atlas.js?v=2.9',
  './app.js?v=2.9',
  './lifeos.js?v=2.9',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async()=>{
    const cache=await caches.open(CACHE_NAME);
    const assets=STATIC_ASSETS.filter(path=>path!=='./' && path!=='./index.html' &&
      (!path.includes('lifeos.js') || !/iPhone|iPod|Android.*Mobile/i.test(self.navigator.userAgent)));
    // A stale edge response must not displace a working offline build.
    const page=await fetch('./index.html?v=2.9',{cache:'reload'});
    const html=await page.clone().text();
    if (!page.ok || !['./atlas.js?v=2.9','./research.js?v=2.9','./sprout.js?v=2.9','./app.js?v=2.9'].every(path=>html.includes(path))) throw Error('等待新版页面');
    await cache.addAll(assets.map(path=>new Request(path,{cache:'reload'})));
    await cache.put('./index.html',page.clone());
    await cache.put('./',page);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith('suixinji-') && k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req=event.request;
  const scope=self.registration.scope;
  if (req.method!=='GET' || !req.url.startsWith(scope)) return;
  const url=new URL(req.url);
  const page=req.mode==='navigate' && [scope,scope+'index.html'].includes(url.origin+url.pathname);
  if (!page && !STATIC_ASSETS.some(path=>new URL(path,scope).href===req.url)) return;
  // Keep HTML and scripts together, and keep share text and API requests out of Cache Storage.
  event.respondWith(caches.open(CACHE_NAME).then(async cache=>
    (await cache.match(page?'./index.html':req)) || fetch(req)));
});
