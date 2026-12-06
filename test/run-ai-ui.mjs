// AI 자동 정리 화면 점검. 진짜 Anthropic 서버는 부르지 않고 fetch를 가짜로 바꿔 요청 내용과 화면 반응만 확인한다.
// 사용: node test/run-ai-ui.mjs   (로컬 서버가 8765 포트에서 이 폴더를 서빙 중이어야 함. BASE 환경변수로 다른 주소도 가능)
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";

const BASE = process.env.BASE || "http://localhost:8765/";
const profile = process.env.TEMP + "/cn-ai";
rmSync(profile, { recursive: true, force: true });
const chrome = spawn(
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ["--headless=new", "--disable-gpu", "--remote-debugging-port=9338", "--user-data-dir=" + profile, "about:blank"],
  { stdio: "ignore" },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let tabs;
for (let i = 0; i < 40; i++) {
  try { tabs = await (await fetch("http://127.0.0.1:9338/json")).json(); break; } catch { await sleep(500); }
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
const reqCount = () => ev("window.__reqs.length");

await send("Runtime.enable");
await send("Page.navigate", { url: BASE + "index.html" });
await sleep(3000);
await ev("window.alert = () => {}; window.confirm = () => true; 0");

// 가짜 Anthropic API: api.anthropic.com 요청만 가로채고 나머지는 그대로 통과
await ev(`window.__reqs = []; window.__mode = "ok";
const realFetch = window.fetch.bind(window);
const AI = { headline: "계약서 확인 일정 협의", summary: "내일 강남역에서 계약서 확인\\n견적서는 금요일까지", todo: ["견적서 보내기 (본인 / 금요일)"],
  events: [{ title: "계약서 확인", date: "2026-12-04", start: "10:00", end: "11:00", location: "강남역", certain: true }],
  category: "계약", person: "", phone: "", uncertain: ["금액이 불확실"] };
window.fetch = async (url, init) => {
  const u = String(url instanceof Request ? url.url : url);
  if (!u.startsWith("https://api.anthropic.com/")) return realFetch(url, init);
  const h = new Headers(init && init.headers); const body = init && init.body ? JSON.parse(init.body) : null;
  window.__reqs.push({ u, auth: h.get("authorization"), beta: h.get("anthropic-beta"), body });
  const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "request-id": "req_test" } });
  if (window.__mode === "401") return json(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
  return json(200, { id: "msg_x", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: JSON.stringify(AI) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1500, output_tokens: 400 } });
}; 0`);

const addCard = (name, text) => ev(`(async () => { const { addResult } = await import("./app.js");
  addResult({ kind: "call", who: "홍길동상사", base: "2026-12-03T12:18", file: { name: ${JSON.stringify(name)}, size: 1, lastModified: Date.UTC(2026, 11, 3, 3, 18) },
    result: { text: ${JSON.stringify(text)}, duration: 120, device: "wasm", loadMs: 1, transcribeMs: 1, gpuNote: "" } }); })()`);
const TEXT = "내일 오전 10시에 강남역에서 계약서 확인하기로 했어요. 연락처는 010-1234-5678입니다. 견적서는 금요일까지 보내주세요.";

// ===== 1. 설정 전: 아무것도 전송되지 않는다 =====
check("처음에는 SDK 파일을 불러오지 않음(앱 시작에 영향 없음)", !(await ev("performance.getEntriesByType('resource').some((e) => e.name.includes('anthropic-sdk'))")));
check("모델 선택 3개, 기본은 가장 저렴한 Haiku", (await ev("document.querySelectorAll('#aiModel option').length")) === 3 && (await ev("document.getElementById('aiModel').value")) === "claude-haiku-5-5");
await addCard("통화 홍길동상사_261203_121830.m4a", TEXT);
await sleep(700);
check("설정 없이 변환 결과가 나와도 AI 요청 없음", (await reqCount()) === 0);
await ev("document.querySelector('#results .runAi').click()");
await sleep(500);
check("키 없이 '자동 정리' → 안내만, 요청 없음", (await reqCount()) === 0 && (await ev("document.querySelector('#results .aiMsg').textContent")).includes("API 키를 저장"));

// ===== 2. 설정 =====
const save = async (key) => { await ev(`document.getElementById('aiKey').value = ${JSON.stringify(key)}; document.getElementById('aiSave').click()`); await sleep(200); return ev("document.getElementById('aiSettingsMsg').textContent"); };
check("엉뚱한 키 형식 거부", (await save("hello")).includes("형식이 아닙니다") && (await ev("localStorage.getItem('call-notes:ai')")) === null);
check("관리자 키 거부", (await save("sk-ant-admin01-abcdefghijklmnopqrstuvwxyz")).includes("관리자 키"));
const KEY = "sk-ant-api03-TESTKEYabcdefghijklmnopqrstuvwxyz";
const m1 = await save(KEY);
check("올바른 키 저장", m1.includes("저장했습니다") && (await ev("JSON.parse(localStorage.getItem('call-notes:ai')).apiKey")) === KEY);
check("키 입력칸은 가려서 표시(password)", (await ev("document.getElementById('aiKey').type")) === "password");
check("저장만으로는 요청 없음", (await reqCount()) === 0);

await ev("document.getElementById('aiModel').value = 'claude-haiku-5-5'; document.getElementById('aiTest').click()");
await sleep(1500);
check("연결 시험 통과(요청 1번, 작은 요청)", (await reqCount()) === 1 && (await ev("window.__reqs[0].body.max_tokens")) === 64 && (await ev("document.getElementById('aiSettingsMsg').textContent")).includes("연결되었습니다"), await ev("document.getElementById('aiSettingsMsg').textContent"));
check("SDK는 이때 비로소 불러옴", await ev("performance.getEntriesByType('resource').some((e) => e.name.includes('anthropic-sdk'))"));
await ev("document.getElementById('aiModel').value = 'claude-opus-5-5'; document.getElementById('aiSave').click(); window.__reqs.length = 0; 0"); // 이후 시험은 Opus 기준

// ===== 3. 버튼으로 정리 =====
await ev("document.querySelector('#results .runAi').click()");
await sleep(2000);
const r1 = await ev("window.__reqs");
check("정리 요청 1번", r1.length === 1, `요청 ${r1.length}번`);
check("요청: 주소·키·거부 대체·모델", r1[0]?.u.startsWith("https://api.anthropic.com/v1/messages") && r1[0].auth === `Bearer ${KEY}` && (r1[0].beta || "").includes("server-side-fallback") && r1[0].body.model === "claude-opus-5-5" && r1[0].body.fallbacks === "default");
check("요청: 구조화 출력 스키마·기준일시", r1[0]?.body.output_config.format.type === "json_schema" && r1[0].body.messages[0].content.includes("2026-12-03 12:18"));
check("요청: 전화번호는 가려서 전송", r1[0] && !JSON.stringify(r1[0].body).includes("010-1234-5678") && r1[0].body.messages[0].content.includes("[전화번호]"));
const msgText = await ev("document.querySelector('#results .aiMsg').textContent");
check("완료 메시지(대장 저장·토큰·비용)", msgText.includes("대장에") && msgText.includes("입력 1,500") && msgText.includes("$0.014"), msgText);
check("AI 일정 카드 표시", (await ev("document.querySelectorAll('#results .events .card').length")) === 1 && (await ev("document.querySelector('#results .evNote').textContent")).includes("AI가 정리한 일정"));
await ev("document.getElementById('tabLedgerBtn').click()");
await sleep(600);
const rec = await ev("(() => { const c = [...document.querySelectorAll('#ledgerList .card')].find((x) => x.textContent.includes('계약서 확인 일정 협의')); return c && { todo: c.querySelector('[data-k=todo]').value, cat: c.querySelector('[data-k=category]').value, memo: c.querySelector('[data-k=memo]').value }; })()");
check("대장에 요약·할 일·분류·메모 저장", !!rec && rec.todo.includes("견적서 보내기") && rec.cat === "계약" && rec.memo.includes("금액이 불확실"), JSON.stringify(rec));
const aiLine = await ev("(() => { const c = [...document.querySelectorAll('#ledgerList .card')].find((x) => x.textContent.includes('계약서 확인 일정 협의')); return c && c.querySelector('.aimeta').textContent; })()");
check("대장 카드에 AI 사용 기록(모델·토큰·비용)", !!aiLine && aiLine.includes("AI 정리 1회") && aiLine.includes("claude-opus-5-5") && aiLine.includes("$0.014"), aiLine);
check("대장 위쪽에 AI 비용 합계", (await ev("document.getElementById('countLabel').textContent")).includes("AI 비용 합계 약 $0.014"), await ev("document.getElementById('countLabel').textContent"));
await ev("document.getElementById('tabConvertBtn').click()");

// ===== 4. 오류 처리 =====
await ev("window.__mode = '401'; window.__reqs.length = 0; 0");
await ev("document.querySelector('#results .runAi').click()");
await sleep(1500);
check("키 오류는 한국어 안내 + 대안 안내", (await ev("document.querySelector('#results .aiMsg').textContent")).includes("API 키가 올바르지 않") && (await ev("document.querySelector('#results .aiMsg').textContent")).includes("AI 앱 방식"));
check("실패 후 버튼 다시 사용 가능", (await ev("document.querySelector('#results .runAi').disabled")) === false);
await ev("window.__mode = 'ok'; 0");

// ===== 5. 자동 실행 =====
await ev("window.__reqs.length = 0; 0");
await ev("document.getElementById('aiAuto').click()"); // 확인창은 true로 대체됨
await sleep(300);
const st = await ev("JSON.parse(localStorage.getItem('call-notes:ai'))");
check("자동 실행 켜기: 동의 기록", st.auto === true && st.consented === true, JSON.stringify({ auto: st.auto, consented: st.consented }));
await addCard("통화 가나다상사_261203_130000.m4a", "모레 오후 2시에 방문하기로 했습니다.");
await sleep(2500);
check("자동 실행: 클릭 없이 AI 요청 1번", (await reqCount()) === 1);
check("자동 실행: 카드에 결과 표시", (await ev("document.querySelector('#results .card .aiMsg').textContent")).includes("자동") === false && (await ev("document.querySelector('#results .card .aiMsg').textContent")).includes("대장에"));

// 자동 실행을 끄면 다시 요청하지 않는다
await ev("document.getElementById('aiAuto').click(); document.getElementById('aiSave').click(); window.__reqs.length = 0; 0");
await sleep(200);
await addCard("통화 다라마상사_261203_140000.m4a", "금요일에 다시 연락드립니다.");
await sleep(1000);
check("자동 실행을 끄면 요청 없음", (await reqCount()) === 0 && (await ev("JSON.parse(localStorage.getItem('call-notes:ai')).auto")) === false);

// ===== 5b. 월 비용 한도 =====
check("한도 입력칸 기본값 1달러", (await ev("document.getElementById('aiLimit').value")) === "1");
await ev("document.getElementById('aiLimit').value = '0.01'; document.getElementById('aiSave').click(); window.__reqs.length = 0; window.__confirmCalls = 0; window.confirm = () => { window.__confirmCalls++; return false; }; 0");
await sleep(200);
check("한도 저장", (await ev("JSON.parse(localStorage.getItem('call-notes:ai')).monthlyLimitUsd")) === 0.01);
await ev("document.getElementById('aiAuto').click(); 0"); // 자동 실행 다시 켜기 (확인창은 false라 켜지지 않음)
await ev("(() => { const s = JSON.parse(localStorage.getItem('call-notes:ai')); s.auto = true; s.consented = true; localStorage.setItem('call-notes:ai', JSON.stringify(s)); })()");
await addCard("통화 마바사상사_261203_150000.m4a", "다음 주 월요일에 방문합니다.");
await sleep(1200);
check("한도 초과: 자동 정리는 건너뛰고 안내", (await reqCount()) === 0 && (await ev("document.querySelector('#results .card .aiMsg').textContent")).includes("한도($0.01)에 도달"), await ev("document.querySelector('#results .card .aiMsg').textContent"));
await ev("window.__confirmCalls = 0; document.querySelector('#results .card .runAi').click()");
await sleep(800);
check("한도 초과: 직접 누르면 확인을 묻고, 거절하면 요청 없음", (await ev("window.__confirmCalls")) === 1 && (await reqCount()) === 0);
await ev("window.confirm = () => true; document.querySelector('#results .card .runAi').click(); 0");
await sleep(2500);
check("한도 초과: 확인하면 계속 진행", (await reqCount()) === 1);
await ev("document.getElementById('aiLimit').value = '0'; document.getElementById('aiSave').click(); window.__reqs.length = 0; 0");
await ev("(() => { const s = JSON.parse(localStorage.getItem('call-notes:ai')); s.auto = true; s.consented = true; localStorage.setItem('call-notes:ai', JSON.stringify(s)); })()"); // 저장이 자동 실행 표시를 덮었으므로 다시 켬
await addCard("통화 아자차상사_261203_160000.m4a", "내일 오후 3시에 뵙겠습니다.");
await sleep(2500);
check("한도 0(제한 없음): 자동 정리 진행", (await reqCount()) === 1);

// ===== 5c. 다른 AI로 넘기기(Claude / ChatGPT / Gemini 열기) =====
await ev("window.__opened = []; window.__clip2 = []; window.open = (u) => { window.__opened.push(u); return null; }; navigator.clipboard.writeText = (t) => { window.__clip2.push(t); return Promise.resolve(); }; window.alert = () => {}; 0");
const reqsBeforeOpen = await reqCount();
await ev("document.querySelectorAll('#results .card')[0].querySelectorAll('.openAi')[1].click()"); // ChatGPT
await sleep(300);
check("ChatGPT 열기: 새 탭 주소 + 프롬프트 복사", (await ev("window.__opened[0]")) === "https://chatgpt.com/" && (await ev("window.__clip2[0] || ''")).includes('"headline"'));
await ev("document.querySelectorAll('#results .card')[0].querySelectorAll('.openAi')[2].click(); document.querySelectorAll('#results .card')[0].querySelectorAll('.openAi')[0].click()");
await sleep(300);
check("Gemini·Claude 열기 주소", (await ev("window.__opened.slice(1).join()")) === "https://gemini.google.com/app,https://claude.ai/new");
check("열기 버튼은 API 요청을 보내지 않음(복사만)", (await reqCount()) === reqsBeforeOpen, `전 ${reqsBeforeOpen} / 후 ${await reqCount()}`);

// ===== 6. 키 지우기 =====
await ev("document.getElementById('aiForget').click()");
check("키 지우기", (await ev("localStorage.getItem('call-notes:ai')")) === null && (await ev("document.getElementById('aiKey').value")) === "");

check("콘솔 오류 없음", errors.length === 0, errors.join(" | "));
console.log(`\n통과 ${pass} / 실패 ${fail}`);
chrome.kill();
process.exit(fail ? 1 : 0);
