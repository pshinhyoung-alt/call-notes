// 앱 파일만 캐시한다(오프라인 실행용). 모델 파일은 Transformers.js가 자체 Cache Storage에 저장한다.
// 오디오·전사문은 어디에도 저장하지 않는다.
const CACHE = "call-notes-v6";
const SHELL = [
  "./", "./index.html", "./app.js", "./worker.js", "./audio.js", "./filename.js", "./prompt.js",
  "./parse-schedule.js", "./quality.js", "./ledger.js", "./export.js", "./ledger-ui.js", "./ledger-apply.js", "./ai-result.js", "./contacts.js", "./report.js", "./ics.js", "./sheets.js", "./ai-config.js", "./ai-client.js", "./ai-ui.js", "./transcript-import.js", "./datecalc.js", "./gcal.js", "./mask.js", "./manifest.json", "./icon.svg",
];

// 크기가 큰 선택 기능 파일(AI 정리용 SDK 번들)은 받지 못해도 앱 설치를 막지 않도록 따로 받는다.
const OPTIONAL = ["./vendor/anthropic-sdk.js"];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL).then(() => Promise.allSettled(OPTIONAL.map((u) => c.add(u)))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// 같은 출처 파일: 네트워크 우선(수정이 바로 반영), 실패 시 캐시
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request)),
  );
});
