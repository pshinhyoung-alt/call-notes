// PC에서 변환한 전사문 불러오기 화면 점검. 사용: node test/run-import-ui.mjs   (로컬 서버 필요: node test/serve.mjs)
import { spawn } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";

const BASE = process.env.BASE || "http://localhost:8765/";
const FIXTURE = readFileSync(new URL("./fixtures/pc-sample.md", import.meta.url), "utf8");
const profile = process.env.TEMP + "/cn-import";
rmSync(profile, { recursive: true, force: true });
const chrome = spawn(
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ["--headless=new", "--disable-gpu", "--remote-debugging-port=9342", "--user-data-dir=" + profile, "about:blank"],
  { stdio: "ignore" },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let tabs;
for (let i = 0; i < 40; i++) {
  try { tabs = await (await fetch("http://127.0.0.1:9342/json")).json(); break; } catch { await sleep(500); }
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
const setFiles = (inputId, files) => ev(`(() => {
  const dt = new DataTransfer();
  for (const [name, content] of ${JSON.stringify(files)}) dt.items.add(new File([content], name));
  const i = document.getElementById(${JSON.stringify(inputId)}); i.files = dt.files; i.dispatchEvent(new Event("change"));
})()`);
const cardsText = () => ev("[...document.querySelectorAll('#results > .card')].map((c) => c.querySelector('strong').textContent + ' | ' + c.querySelector('.muted').textContent)");
const ledgerHeads = () => ev("[...document.querySelectorAll('#ledgerList .card')].map((c) => c.querySelector('.rec-head').textContent + ' | ' + c.querySelector('.sub1').textContent)");
const clickLedger = (needle) => ev(`(() => { const c = [...document.querySelectorAll('#results > .card')].find((x) => x.querySelector('strong').textContent.includes(${JSON.stringify(needle)})); c.querySelector('.addLedger').click(); })()`);

await send("Runtime.enable");
await send("Page.navigate", { url: BASE + "index.html" });
await sleep(3000);
await ev(`window.alert = () => {}; window.confirm = () => true; window.__api = 0;
const rf = window.fetch.bind(window); window.fetch = (u, o) => { if (String(u instanceof Request ? u.url : u).includes("api.anthropic.com")) window.__api++; return rf(u, o); }; 0`);

// 준비: 같은 통화를 통화 대장 탭의 '통화 추가'로 먼저 넣어 둔다(길이 12초)
await ev(`(async () => {
  let blob; for (let i = 0; i < 6 && !blob; i++) { try { blob = await (await fetch("test/sample-ko.wav", { cache: "no-store" })).blob(); } catch { await new Promise((r) => setTimeout(r, 1000)); } }
  const dt = new DataTransfer(); dt.items.add(new File([blob], "통화 홍길동상사_261203_121830.m4a", { type: "audio/wav" }));
  const i = document.getElementById("ledgerPick"); i.files = dt.files; i.dispatchEvent(new Event("change"));
})()`);
await sleep(2500);
await ev("document.getElementById('addBtn').click()");
await sleep(700);
let heads = await ledgerHeads();
check("준비: 대장에 오디오 기준 기록 1건(길이 12초)", heads.length === 1 && heads[0].includes("12초"), heads[0]);

// ===== 불러오기 =====
await ev("document.getElementById('tabConvertBtn').click()");
await setFiles("importPick", [
  ["통화 홍길동상사_261203_121830.md", FIXTURE],
  ["통화 가나다상사_261203_130000.txt", "모레 오후 2시에 방문합니다."],
  ["비어있음.txt", "   "],
]);
await sleep(1200);
const imsg = await ev("document.getElementById('importMsg').textContent");
check("2건 불러옴 + 안내", imsg.includes("2건을 불러왔습니다") && imsg.includes("비어 있어 건너뜀") && imsg.includes("추정했습니다"), imsg);
let cards = await cardsText();
check("결과 카드 2개", cards.length === 2, JSON.stringify(cards));
check("머리말 있는 .md: 원래 녹음 이름·길이·출처 표시", cards.some((c) => c.includes("통화 홍길동상사_261203_121830.m4a") && c.includes("길이 4분 31초 · PC에서 변환한 전사문")));
check("머리말 없는 .txt: 이름 추정(.m4a)·길이 미상", cards.some((c) => c.includes("통화 가나다상사_261203_130000.m4a") && c.includes("길이 미상 · PC에서 변환한 전사문")));
check("전사문이 입력칸에 들어감", (await ev("[...document.querySelectorAll('#results > .card textarea:not(.aiPaste)')].map((t) => t.value).join('|')")).includes("계약서 확인하기로 했어요"));
check("규칙 기반 일정 후보도 동작(기준일 12/3 → '내일' 12/4)", (await ev("[...document.querySelectorAll('#results > .card')].find((c) => c.querySelector('strong').textContent.includes('홍길동상사')).querySelector('.events .s')?.value")) === "2026-12-04T10:00");

// ===== 대장 저장: 같은 통화는 합쳐지고, 새 통화는 새 줄 =====
await clickLedger("통화 홍길동상사");
await clickLedger("통화 가나다상사");
await sleep(900);
await ev("document.getElementById('tabLedgerBtn').click()");
await sleep(600);
heads = await ledgerHeads();
check("대장 2건(같은 통화는 새 줄이 아니라 합쳐짐)", heads.length === 2, JSON.stringify(heads));
check("합쳐진 줄의 길이가 PC 도구의 정확한 길이로 갱신", heads.some((h) => h.includes("2026-12-03(목) 12:18 · 4분 31초")), JSON.stringify(heads));
check("새 줄: 길이 미상", heads.some((h) => h.includes("2026-12-03(목) 13:00 · 길이 미상") && h.includes("가나다상사")), JSON.stringify(heads));

// ===== 머리말 없는 .txt가 기존 통화와 같은 이름이면 그 줄에 붙고, 길이는 지워지지 않는다 =====
await ev("document.getElementById('tabConvertBtn').click()");
await setFiles("importPick", [["통화 홍길동상사_261203_121830.txt", "다시 불러온 본문입니다."]]);
await sleep(800);
check("대장에 같은 이름이 있으면 '추정' 안내 없이 연결", !(await ev("document.getElementById('importMsg').textContent")).includes("추정했습니다"));
await clickLedger("통화 홍길동상사");
await sleep(700);
await ev("document.getElementById('tabLedgerBtn').click()");
await sleep(600);
heads = await ledgerHeads();
check("길이 없는 전사문을 합쳐도 기존 길이 유지, 줄 수 그대로", heads.length === 2 && heads.some((h) => h.includes("12:18 · 4분 31초")), JSON.stringify(heads));

check("불러오기만으로는 AI 요청이 나가지 않음", (await ev("window.__api")) === 0);
check("콘솔 오류 없음", errors.length === 0, errors.join(" | "));
console.log(`\n통과 ${pass} / 실패 ${fail}`);
chrome.kill();
process.exit(fail ? 1 : 0);
