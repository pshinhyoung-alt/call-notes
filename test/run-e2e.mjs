// headless Chrome으로 test/e2e.html을 열어 실제 Whisper 변환이 끝날 때까지 기다린다.
// 사용: node test/run-e2e.mjs [모델] (로컬 서버가 8765 포트에서 이 폴더를 서빙 중이어야 함)
import { spawn } from "node:child_process";
const BASE = process.env.BASE || "http://localhost:8765/"; // 점검할 주소(끝에 / 포함). 기본은 로컬 서버
const model = process.argv[2] || "whisper-tiny";
const chrome = spawn("C:/Program Files/Google/Chrome/Application/chrome.exe",
  ["--headless=new", "--disable-gpu", "--remote-debugging-port=9333", "--user-data-dir=" + process.env.TEMP + "/cn-e2e", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let tabs;
for (let i = 0; i < 30; i++) { try { tabs = await (await fetch("http://127.0.0.1:9333/json")).json(); break; } catch { await sleep(500); } }
const page = tabs.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send("Page.navigate", { url: `${BASE}test/e2e.html?model=${model}&gpu=${process.argv[3]||0}` });
let text = "";
const t0 = Date.now();
while (Date.now() - t0 < 270000) {
  await sleep(3000);
  const r = await send("Runtime.evaluate", { expression: "document.getElementById('out')?.textContent || ''" });
  text = r.result?.result?.value || "";
  if (/E2E-OK|E2E-FAIL/.test(text)) break;
}
console.log(text);
chrome.kill(); process.exit(0);
