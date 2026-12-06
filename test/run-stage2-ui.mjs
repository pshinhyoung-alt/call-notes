// 2단계 화면 점검: 연락처 번호 채우기, 변환 결과 → 대장 반영(AI 답변 붙여넣기), 일정 .ics, PDF 보고서.
// 사용: node test/run-stage2-ui.mjs <내보낸 파일을 저장할 폴더>   (로컬 서버가 8765 포트에서 이 폴더를 서빙 중이어야 함)
import { spawn } from "node:child_process";
const BASE = process.env.BASE || "http://localhost:8765/"; // 점검할 주소(끝에 / 포함). 기본은 로컬 서버
import { writeFileSync, rmSync } from "node:fs";

const outDir = process.argv[2];
const profile = process.env.TEMP + "/cn-stage2";
rmSync(profile, { recursive: true, force: true });
const chrome = spawn(
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ["--headless=new", "--disable-gpu", "--remote-debugging-port=9337", "--user-data-dir=" + profile, "about:blank"],
  { stdio: "ignore" },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let tabs;
for (let i = 0; i < 40; i++) {
  try { tabs = await (await fetch("http://127.0.0.1:9337/json")).json(); break; } catch { await sleep(500); }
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
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { if (ok) pass++; else fail++; console.log(`${ok ? "OK  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`); };
const count = () => ev("document.querySelectorAll('#ledgerList .card').length");
const setFiles = (inputId, files) => ev(`(() => {
  const dt = new DataTransfer();
  for (const [name, content] of ${JSON.stringify(files)}) dt.items.add(new File([content], name));
  const i = document.getElementById(${JSON.stringify(inputId)}); i.files = dt.files; i.dispatchEvent(new Event("change"));
})()`);

await send("Runtime.enable");
await send("Page.enable");
await send("Page.navigate", { url: BASE + "index.html" });
await sleep(3000);
await ev("window.alert = () => {}; window.confirm = () => true; window.print = () => {}; 0");

// ===== A. 연락처 =====
const CSV = [
  '"First Name","Middle Name","Last Name","Organization Name","Phone 1 - Label","Phone 1 - Value"',
  '"길동","","홍","상사","Mobile","+82 10-9999-8888"',
  '"영희","","박","","Mobile","010-5555-6666"',
  '"철수","","박","","Mobile","010-6666-7777"',
].join("\n");
await setFiles("contactsPick", [["contacts.csv", CSV]]);
await sleep(600);
check("연락처 3명 가져옴", (await ev("document.getElementById('contactsMsg').textContent")).includes("3명"), await ev("document.getElementById('contactsMsg').textContent"));

// 이름+회사 일치(홍길동상사) → 미리보기에서 번호 자동, 동명이인(박)·없는 이름은 비움
await ev(`(async () => {
  const dt = new DataTransfer();
  for (const n of ["통화 홍길동상사_261203_121830.m4a", "통화 박_261203_130000.m4a", "통화 없는사람_261203_140000.m4a"]) dt.items.add(new File([new Uint8Array(10)], n));
  const i = document.getElementById("ledgerPick"); i.files = dt.files; i.dispatchEvent(new Event("change"));
})()`);
await sleep(1500);
const pv = await ev("[...document.querySelectorAll('#pending .card')].map((c) => ({ n: c.querySelector('.n').value, p: c.querySelector('.p').value, info: c.querySelector('.info').textContent }))");
check("미리보기: 이름+회사로 번호 채움(+82 → 국내 형식)", pv[0]?.p === "010-9999-8888" && pv[0].info.includes("연락처에서 채움"), JSON.stringify(pv[0]));
check("미리보기: 동명이인 '박'은 번호 비움", pv[1]?.p === "", JSON.stringify(pv[1]));
check("미리보기: 없는 이름은 번호 비움", pv[2]?.p === "");
await ev("document.getElementById('addBtn').click()");
await sleep(700);
check("대장 3건", (await count()) === 3);

// 나중에 연락처를 가져오는 경우: 번호 비어 있는 기록 채우기(홍길동상사는 이미 있음, 나머지는 못 채움)
await ev("document.getElementById('fillBtn').click()");
await sleep(500);
check("채울 대상 없음 안내", (await ev("document.getElementById('contactsMsg').textContent")).includes("채울 수 있는 기록이 없습니다"), await ev("document.getElementById('contactsMsg').textContent"));

// 폰 연락처 앱의 내보내기(.vcf)도 가져올 수 있어야 한다
await setFiles("contactsPick", [["contacts.vcf", "BEGIN:VCARD\nVERSION:3.0\nN:홍;길동;;;\nFN:홍길동\nTEL;TYPE=CELL:010-9999-8888\nEND:VCARD\nBEGIN:VCARD\nVERSION:3.0\nFN:이영희\nEND:VCARD"]]);
await sleep(600);
check(".vcf 연락처 가져오기(번호 있는 1명만)", (await ev("document.getElementById('contactsMsg').textContent")).includes("1명을 가져왔습니다"), await ev("document.getElementById('contactsMsg').textContent"));

// ===== B. 변환 결과 → AI 답변 → 대장 =====
await ev(`window.__clip = []; navigator.clipboard.writeText = (t) => { window.__clip.push(t); return Promise.resolve(); }; 0`);
await ev(`document.getElementById('tabConvertBtn').click(); (async () => {
  const { addResult } = await import("./app.js");
  addResult({ kind: "call", who: "홍길동상사", base: "2026-12-03T12:18",
    file: { name: "통화 홍길동상사_261203_121830.m4a", size: 7000000, lastModified: Date.UTC(2026, 11, 3, 3, 18) },
    result: { text: "내일 오전 10시에 강남역에서 계약서 확인하기로 했어요. 견적서는 금요일까지 보내주세요.", duration: 271, device: "wasm", loadMs: 1000, transcribeMs: 100000, gpuNote: "" } });
})()`);
await sleep(800);
check("변환 결과 카드 생성 + 규칙 일정 후보", (await ev("document.querySelectorAll('#results .events .card').length")) >= 1);

await ev("document.querySelector('#results .copyStructured').click()");
await sleep(300);
const prompt = await ev("window.__clip[window.__clip.length - 1] || ''");
check("구조화 프롬프트: 스키마·기준일시·전사문", ['"headline"', '"events"', "2026-12-03 12:18", "[전사문]", "내일 오전 10시"].every((s) => prompt.includes(s)));

// 편의 기능: 프롬프트 길이 안내, 공유 버튼(지원할 때만), 클립보드에서 붙여넣기
check("프롬프트 길이 안내", (await ev("document.querySelector('#results .promptLen').textContent")).includes("프롬프트 길이 약"));
check("공유 버튼은 브라우저가 지원할 때만 표시", (await ev("document.querySelector('#results .shareAi').hidden")) === !(await ev("!!navigator.share")));
await ev(`navigator.clipboard.readText = () => Promise.resolve('{"headline":"클립보드에서"}'); document.querySelector('#results .pasteClip').click(); 0`);
await sleep(300);
check("클립보드에서 붙여넣기", (await ev("document.querySelector('#results .aiPaste').value")) === '{"headline":"클립보드에서"}');
await ev(`navigator.clipboard.readText = () => Promise.reject(new Error('denied')); document.querySelector('#results .pasteClip').click(); 0`);
await sleep(300);
check("클립보드 권한이 막히면 직접 붙여넣기 안내", (await ev("document.querySelector('#results .aiMsg').textContent")).includes("길게 눌러"));

// 잘못된 답변
await ev(`const ta = document.querySelector('#results .aiPaste'); ta.value = '그냥 말로 정리했어요'; document.querySelector('#results .applyAi').click(); 0`);
await sleep(300);
check("잘못된 AI 답변 → 안내 문구", (await ev("document.querySelector('#results .aiMsg').textContent")).includes("JSON을 찾지 못했습니다"));

// 정상 답변(코드 블록 포함)
const AI = {
  headline: "계약서 확인 일정 협의", summary: "내일 강남역에서 계약서 확인\n견적서는 금요일까지", todo: ["견적서 보내기 (본인 / 금요일)"],
  events: [
    { title: "계약서 확인", date: "2026-12-04", start: "10:00", end: "11:00", location: "강남역", certain: true },
    { title: "견적서 발송 마감", date: "2026-12-11", start: "", end: "", location: "", certain: false },
  ],
  category: "계약", person: "홍길동", phone: "", uncertain: ["금액이 불확실"],
};
await ev(`document.querySelector('#results .aiPaste').value = "정리했습니다.\\n\`\`\`json\\n" + ${JSON.stringify(JSON.stringify(AI))} + "\\n\`\`\`"; document.querySelector('#results .applyAi').click(); 0`);
await sleep(900);
const msgText = await ev("document.querySelector('#results .aiMsg').textContent");
check("대장 반영 메시지", msgText.includes("이미 있던 기록에 반영") || msgText.includes("새로 추가"), msgText);
check("AI 일정 2건 표시", (await ev("document.querySelectorAll('#results .events .card').length")) === 2);
check("확실한 일정만 .ics 기본 포함", (await ev("[...document.querySelectorAll('#results .events .card')].map((c) => c.querySelector('.inc').checked)")).join() === "true,false");

// .ics 다운로드
await ev(`window.__dl = [];
HTMLAnchorElement.prototype.click = function () {
  const a = this;
  fetch(a.href).then((r) => r.arrayBuffer()).then((b) => {
    let s = ""; const u = new Uint8Array(b);
    for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192));
    window.__dl.push({ name: a.download, b64: btoa(s) });
  });
}; 0`);
await ev("document.querySelector('#results .icsBtn').click()");
await sleep(700);
let dls = await ev("window.__dl");
const ics = dls[0] ? Buffer.from(dls[0].b64, "base64").toString("utf8") : "";
if (dls[0]) writeFileSync(`${outDir}/test.ics`, ics);
check(".ics 생성(체크한 1건만)", ics.includes("BEGIN:VCALENDAR") && (ics.match(/BEGIN:VEVENT/g) || []).length === 1 && ics.includes("DTSTART;TZID=Asia/Seoul:20261204T100000") && ics.includes("LOCATION:강남역"), dls[0]?.name);
// 두 번째 일정도 체크 후 다시
await ev("document.querySelectorAll('#results .events .card')[1].querySelector('.inc').click(); window.__dl = []; document.querySelector('#results .icsBtn').click(); 0");
await sleep(700);
dls = await ev("window.__dl");
const ics2 = Buffer.from(dls[0].b64, "base64").toString("utf8");
check(".ics 2건(종일 포함)", (ics2.match(/BEGIN:VEVENT/g) || []).length === 2 && ics2.includes("DTSTART;VALUE=DATE:20261211") && ics2.includes("DTEND;VALUE=DATE:20261212"));

// 대장 탭에서 반영 내용 확인
await ev("document.getElementById('tabLedgerBtn').click()");
await sleep(700);
const rec = await ev("(() => { const c = [...document.querySelectorAll('#ledgerList .card')].find((x) => x.textContent.includes('계약서 확인 일정 협의')); return c ? { t: c.textContent, k: c.querySelector('[data-k=todo]').value, s: c.querySelector('[data-k=schedule]').value, cat: c.querySelector('[data-k=category]').value, memo: c.querySelector('[data-k=memo]').value, phone: c.querySelector('[data-k=phone]').value, name: c.querySelector('[data-k=name]').value } : null; })()");
check("대장에 한 줄 요약·할 일·분류 반영", !!rec && rec.k === "- 견적서 보내기 (본인 / 금요일)" && rec.cat === "계약", JSON.stringify(rec));
check("대장 일정 칸에 날짜·요일·시각", !!rec && rec.s.includes("2026-12-04(금) 10:00~11:00 계약서 확인 @강남역") && rec.s.includes("종일 견적서 발송 마감 (확인 필요)"));
check("의심 내용은 메모로, 기존 번호·이름 유지", !!rec && rec.memo.includes("[확인 필요] 금액이 불확실") && rec.phone === "010-9999-8888" && rec.name === "홍길동상사");
check("같은 파일 → 새 줄이 아니라 기존 기록 갱신(3건 유지)", (await count()) === 3);

// 요약 없이 대장에만 추가(새 파일)
await ev(`document.getElementById('tabConvertBtn').click(); (async () => {
  const { addResult } = await import("./app.js");
  addResult({ kind: "memo", who: "", base: "2026-12-05T09:00", file: { name: "Voice 261205_090000.m4a", size: 1, lastModified: Date.now() },
    result: { text: "회의 메모", duration: 61, device: "wasm", loadMs: 1, transcribeMs: 1, gpuNote: "" } });
})()`);
await sleep(600);
await ev("document.querySelector('#results .card .addLedger').click()");
await sleep(600);
await ev("document.getElementById('tabLedgerBtn').click()");
await sleep(600);
check("요약 없이 추가 → 4건", (await count()) === 4);

// ===== B2. 구글 시트로 보내기(선택) — 설정 전에는 어떤 요청도 나가면 안 된다 =====
await ev(`window.__reqs = [];
window.fetch = async (u, o) => { window.__reqs.push({ u: String(u), body: o && o.body ? JSON.parse(o.body) : null });
  return { text: async () => JSON.stringify({ ok: true, added: 2, updated: 1 }) }; }; 0`);
await ev("document.getElementById('sheetSend').click()");
await sleep(300);
check("설정 전 '보내기'는 요청 없이 안내만", (await ev("window.__reqs.length")) === 0 && (await ev("document.getElementById('sheetMsg').textContent")).includes("먼저"));

await ev("document.getElementById('sheetUrl').value = 'https://evil.example.com/macros/s/AKfy/exec'; document.getElementById('sheetSave').click()");
await sleep(200);
check("엉뚱한 주소는 저장 거부", (await ev("document.getElementById('sheetMsg').textContent")).includes("올바르지 않습니다") && (await ev("localStorage.getItem('call-notes:sheets')")) === null);

await ev("document.getElementById('tokenBtn').click()");
const tok = await ev("document.getElementById('sheetToken').value");
check("토큰 24자 생성", /^[A-Za-z0-9]{24}$/.test(tok), tok);
await ev("document.getElementById('scriptBtn').click()");
await sleep(300);
const scriptText = await ev("window.__clip[window.__clip.length - 1] || ''");
check("스크립트 코드 복사(토큰 포함, doPost 포함)", scriptText.includes(`const TOKEN = "${tok}";`) && scriptText.includes("function doPost"));

await ev("document.getElementById('sheetUrl').value = 'https://script.google.com/macros/s/AKfycbxTEST_id-1/exec'; document.getElementById('sheetSave').click()");
await sleep(200);
check("올바른 주소·토큰 저장", (await ev("JSON.parse(localStorage.getItem('call-notes:sheets')).token")) === tok);
check("저장만으로는 요청이 나가지 않음", (await ev("window.__reqs.length")) === 0);

const visibleCount = await ev("document.querySelectorAll('#ledgerList .card').length");
await ev("document.getElementById('sheetSend').click()");
await sleep(600);
const reqs = await ev("window.__reqs");
check("'보내기'를 누르면 요청 1번(표시된 항목 전체)", reqs.length === 1 && reqs[0].body.rows.length === visibleCount, `요청 ${reqs.length}번, 행 ${reqs[0]?.body.rows.length}/${visibleCount}`);
check("요청 내용: 주소·토큰·머리글(파일명 포함)", reqs[0]?.u === "https://script.google.com/macros/s/AKfycbxTEST_id-1/exec" && reqs[0].body.token === tok && reqs[0].body.header.includes("파일명") && reqs[0].body.header[0] === "날짜");
check("결과 메시지", (await ev("document.getElementById('sheetMsg').textContent")).includes("새로 추가 2건, 기존 줄 갱신 1건"), await ev("document.getElementById('sheetMsg').textContent"));

// 검색으로 걸러진 항목만 보내는지
await ev("(() => { const q = document.getElementById('q'); q.value = '홍길동'; q.dispatchEvent(new Event('input')); window.__reqs.length = 0; })()");
await ev("document.getElementById('sheetSend').click()");
await sleep(600);
check("검색으로 걸러진 항목만 전송", (await ev("window.__reqs[0].body.rows.length")) === (await count()));
await ev("(() => { const q = document.getElementById('q'); q.value = ''; q.dispatchEvent(new Event('input')); })()");

await ev("document.getElementById('sheetForget').click()");
check("설정 지우기", (await ev("localStorage.getItem('call-notes:sheets')")) === null && (await ev("document.getElementById('sheetUrl').value")) === "");

// ===== C. PDF =====
await ev("document.getElementById('pdfBtn').click()");
await sleep(500);
check("보고서 영역 채워짐", (await ev("document.getElementById('print-area').textContent")).includes("4건"));
const pdf = await send("Page.printToPDF", { printBackground: false, preferCSSPageSize: false, paperWidth: 8.27, paperHeight: 11.69 });
writeFileSync(`${outDir}/report.pdf`, Buffer.from(pdf.result.data, "base64"));
check("PDF 생성", pdf.result.data.length > 5000, `${Math.round(pdf.result.data.length * 0.75 / 1024)}KB`);

check("콘솔 오류 없음", errors.length === 0, errors.join(" | "));
console.log(`\n통과 ${pass} / 실패 ${fail}`);
chrome.kill();
process.exit(fail ? 1 : 0);
