// Trip Planner — service worker
// 앱 화면과 라이브러리를 캐시해 두어, 설치 후 오프라인에서도 열리게 한다.
// 앱을 수정해 다시 배포할 때는 VERSION 값을 올리면 사용자 기기의 캐시가 갱신된다.
const VERSION = 'v20';
const APP_CACHE = `app-${VERSION}`;
const LIB_CACHE = `lib-${VERSION}`;

const APP_SHELL = [
  './',
  './index.html',
  './sheet-sync.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-192.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png'
];

// 외부 라이브러리(CDN·웹폰트): 캐시를 먼저 쓰고 뒤에서 갱신
const LIB_HOSTS = [
  'cdn.tailwindcss.com',
  'unpkg.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(APP_CACHE)
      // cache: 'reload' — 브라우저 HTTP 캐시(GitHub Pages는 10분)에 남은 옛 파일 대신 서버의 새 파일을 받는다
      .then((cache) => cache.addAll(APP_SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== APP_CACHE && k !== LIB_CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 앱 화면: 네트워크 우선(최신 버전), 오프라인이면 캐시
  // cache: 'no-cache' — 매번 서버에 바뀌었는지 물어본다(안 바뀌었으면 304로 가볍게 끝남)
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          const copy = res.clone();
          caches.open(APP_CACHE).then((c) => c.put('./index.html', copy));
          return res;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // 같은 사이트의 파일(sheet-sync.js·아이콘·매니페스트)도 네트워크 우선:
  // 새 index.html 이 옛 sheet-sync.js 와 섞여 뜨지 않게. 오프라인이면 캐시
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(APP_CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // CDN 라이브러리·폰트
  if (LIB_HOSTS.includes(url.hostname)) {
    event.respondWith(
      caches.open(LIB_CACHE).then((cache) =>
        cache.match(req).then((hit) => {
          const fresh = fetch(req)
            .then((res) => {
              if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
              return res;
            })
            .catch(() => hit);
          return hit || fresh;
        })
      )
    );
  }
  // 지도 타일·장소 검색 등은 브라우저 기본 동작에 맡긴다.
});
