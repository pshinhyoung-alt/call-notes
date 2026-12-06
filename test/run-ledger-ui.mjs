// headless Chrome으로 통화 대장 화면을 실제로 조작해 본다. (로컬 서버가 8765 포트에서 이 폴더를 서빙 중이어야 함)
// 사용: node test/run-ledger-ui.mjs <내보낸 파일을 저장할 폴더>
import { spawn } from "node:child_process";
const BASE = process.env.BASE || "http://localhost:8765/"; // 점검할 주소(끝에 / 포함). 기본은 로컬 서버
import { writeFileSync, rmSync } from "node:fs";

const outDir = process.argv[2];
const profile = process.env.TEMP + "/cn-ledger";
rmSync(profile, { recursive: true, force: true });
const chrome = spawn(
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ["--headless=new", "--disable-gpu", "--remote-debugging-port=9336", "--user-data-dir=" + profile, "about:blank"],
  { stdio: "ignore" },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let tabs;
for (let i = 0; i < 40; i++) {
  try { tabs = await (await fetch("http://127.0.0.1:9336/json")).json(); break; } catch { await sleep(500); }
}
const ws = new WebSocket(tabs.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pend = new Map();
const errors = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) pend.get(m.id)?.(m);
  else if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval 오류");
  return r.result.result.value;
};
const nav = async (url) => { await send("Page.navigate", { url }); await sleep(2500); };
const prep = () => ev("window.alert = () => {}; window.confirm = () => true; 0");
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { if (ok) pass++; else fail++; console.log(`${ok ? "OK  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`); };
const setQ = (v) => ev(`(() => { const q = document.getElementById("q"); q.value = ${JSON.stringify(v)}; q.dispatchEvent(new Event("input")); })()`);
const count = () => ev("document.querySelectorAll('#ledgerList .card').length");

await send("Runtime.enable");
await nav(BASE + "index.html");
await prep();

check("기본 탭은 통화 대장", await ev("!document.getElementById('tab-ledger').hidden && document.getElementById('tab-convert').hidden"));
check("처음엔 기록 없음", (await ev("document.getElementById('ledgerList').textContent")).includes("아직 기록이 없습니다"));

// 실제 wav 파일을 삼성 통화 파일명으로 선택
await ev(`(async () => {
  // 새 Chrome 프로필의 첫 요청은 가끔 실패하므로 몇 번 재시도한다
  let blob;
  for (let i = 0; i < 6 && !blob; i++) {
    try { blob = await (await fetch("test/sample-ko.wav", { cache: "no-store" })).blob(); }
    catch { await new Promise((r) => setTimeout(r, 1000)); }
  }
  if (!blob) throw new Error("sample-ko.wav를 가져오지 못했습니다");
  const dt = new DataTransfer();
  dt.items.add(new File([blob], "통화 홍길동상사_261203_121830.m4a", { type: "audio/wav" }));
  dt.items.add(new File([blob], "통화 010-1234-5678_261124_122155.m4a", { type: "audio/wav" }));
  const inp = document.getElementById("ledgerPick");
  inp.files = dt.files;
  inp.dispatchEvent(new Event("change"));
})()`);
await sleep(2500);
const pv = await ev(`[...document.querySelectorAll('#pending .card')].map((c) => ({
  name: c.querySelector('.n').value, phone: c.querySelector('.p').value,
  date: c.querySelector('.d').value, time: c.querySelector('.t').value, info: c.querySelector('.info').textContent }))`);
check("미리보기 2건", pv.length === 2);
check("이름형: 이름·날짜·시각 자동", pv[0]?.name === "홍길동상사" && pv[0]?.date === "2026-12-03" && pv[0]?.time === "12:18", JSON.stringify(pv[0]));
check("번호형: 번호 자동", pv[1]?.phone === "010-1234-5678" && pv[1]?.name === "", JSON.stringify(pv[1]));
check("통화 길이 읽음(약 12초)", /12초/.test(pv[0]?.info || ""), pv[0]?.info);

await ev("document.getElementById('addBtn').click()");
await sleep(800);
check("대장에 2건", (await count()) === 2);
check("최신순 + 요일 표시", (await ev("document.querySelector('#ledgerList .rec-head').textContent")).startsWith("2026-12-03(목) 12:18"));

// 수정 → 저장
await ev(`(() => {
  const c = document.querySelector('#ledgerList .card');
  c.querySelector('[data-k=headline]').value = '간병인 배치 문의';
  c.querySelector('[data-k=summary]').value = '요양병원 협약 문의';
  c.querySelector('[data-k=category]').value = '업무';
  c.querySelector('[data-k=phone]').value = '01099998888';
  c.querySelector('.save').click();
})()`);
await sleep(600);
check("수정 저장 반영(번호 서식 포함)",
  (await ev("document.querySelector('#ledgerList .card').textContent")).includes("010-9999-8888") &&
  (await ev("document.querySelector('#ledgerList .headline').textContent")) === "간병인 배치 문의");

// 새로고침 후에도 남는지(IndexedDB)
await nav(BASE + "index.html");
await prep();
check("새로고침 후에도 유지", (await count()) === 2 && (await ev("document.querySelector('#ledgerList .headline').textContent")) === "간병인 배치 문의");

// 검색
await setQ("홍길동");
check("검색 '홍길동' → 1건", (await count()) === 1);
await setQ("없는말zzz");
check("검색 결과 없음 안내", (await ev("document.getElementById('ledgerList').textContent")).includes("검색 결과가 없습니다"));
await setQ("업무");
check("분류로 검색", (await count()) === 1);
await setQ("");

// 내보내기: 앵커 클릭을 가로채 blob 내용을 받아온다
await ev(`window.__dl = [];
HTMLAnchorElement.prototype.click = function () {
  const a = this;
  fetch(a.href).then((r) => r.arrayBuffer()).then((b) => {
    let s = ""; const u = new Uint8Array(b);
    for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192));
    window.__dl.push({ name: a.download, b64: btoa(s) });
  });
}; 0`);
for (const bid of ["xlsxBtn", "csvBtn", "backupBtn"]) await ev(`document.getElementById('${bid}').click()`);
await sleep(1200);
const dls = await ev("window.__dl");
check("내보내기 3개 생성", dls.length === 3, dls.map((d) => d.name).join(", "));
const safeName = (n) => n.replace(/[^\w.-]/g, (c) => (/[가-힣]/.test(c) ? c : "_"));
for (const d of dls) writeFileSync(`${outDir}/${safeName(d.name)}`, Buffer.from(d.b64, "base64"));
const backup = dls.find((d) => d.name.endsWith(".json"));
const backupText = Buffer.from(backup.b64, "base64").toString("utf8");
check("백업 JSON 2건", JSON.parse(backupText).records.length === 2);

// 삭제 → 복원
await ev("document.querySelector('#ledgerList .card .del').click()");
await sleep(500);
check("삭제 후 1건", (await count()) === 1);
await ev(`(() => {
  const dt = new DataTransfer();
  dt.items.add(new File([${JSON.stringify(backupText)}], "b.json", { type: "application/json" }));
  const i = document.getElementById('restorePick'); i.files = dt.files; i.dispatchEvent(new Event('change'));
})()`);
await sleep(800);
const msg = await ev("document.getElementById('backupMsg').textContent");
check("복원 후 2건 + 메시지", (await count()) === 2 && msg.includes("2건을 복원"), msg);
check("복원 시 요약 내용 보존", (await ev("document.getElementById('ledgerList').textContent")).includes("간병인 배치 문의"));

// 잘못된 백업 거부
await ev(`(() => {
  const dt = new DataTransfer(); dt.items.add(new File(["안녕"], "x.json"));
  const i = document.getElementById('restorePick'); i.files = dt.files; i.dispatchEvent(new Event('change'));
})()`);
await sleep(500);
check("잘못된 백업 파일 안내", (await ev("document.getElementById('backupMsg').textContent")).includes("JSON"));

// 탭 전환
await ev("document.getElementById('tabConvertBtn').click()");
check("변환 탭으로 전환", await ev("document.getElementById('tab-ledger').hidden && !document.getElementById('tab-convert').hidden && !!document.getElementById('files')"));

check("콘솔 오류 없음", errors.length === 0, errors.join(" | "));
console.log(`\n통과 ${pass} / 실패 ${fail}`);
chrome.kill();
process.exit(fail ? 1 : 0);
