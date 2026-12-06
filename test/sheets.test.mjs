import test from "node:test";
import assert from "node:assert/strict";
import { appsScriptCode, isValidSheetUrl, makeToken, sendToSheet } from "../sheets.js";
import { buildRecord } from "../ledger.js";

// ---- 구글 Apps Script 실행 환경 흉내(시트·잠금·응답). 사용자가 붙여 넣을 코드를 그대로 실행한다. ----
function makeEnv(code) {
  const sheets = new Map();
  class Range {
    constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
    #check() { if (this.r + this.nr - 1 > this.sh.maxRows) throw new Error("범위가 시트 밖입니다"); }
    getValues() {
      return Array.from({ length: this.nr }, (_, i) => Array.from({ length: this.nc }, (_, j) => (this.sh.grid[this.r - 1 + i]?.[this.c - 1 + j] ?? "")));
    }
    setValues(v) {
      this.#check();
      v.forEach((row, i) => row.forEach((val, j) => {
        const R = this.r - 1 + i, C = this.c - 1 + j;
        (this.sh.grid[R] ||= [])[C] = this.sh.textFmt.has(`${R},${C}`) || !/^\d+$/.test(val) ? val : { autoConvertedToNumber: val }; // 서식이 없으면 구글이 숫자로 바꿔 앞자리 0이 사라진다
      }));
      return this;
    }
    setNumberFormat(f) {
      if (f === "@") for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sh.textFmt.add(`${this.r - 1 + i},${this.c - 1 + j}`);
      return this;
    }
    setFontWeight() { return this; }
    setBackground() { return this; }
  }
  class Sheet {
    grid = []; maxRows = 1000; textFmt = new Set(); frozen = {};
    getMaxRows() { return this.maxRows; }
    getLastRow() { let last = 0; this.grid.forEach((r, i) => { if (r && r.some((x) => x !== undefined && x !== "")) last = i + 1; }); return last; }
    getRange(r, c, nr = 1, nc = 1) { return new Range(this, r, c, nr, nc); }
    insertRowsAfter(pos, n) { this.maxRows += n; }
    setFrozenRows(n) { this.frozen.rows = n; }
    setFrozenColumns(n) { this.frozen.cols = n; }
  }
  const SpreadsheetApp = { getActiveSpreadsheet: () => ({ getSheetByName: (n) => sheets.get(n) || null, insertSheet: (n) => { const s = new Sheet(); sheets.set(n, s); return s; } }) };
  const LockService = { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) };
  const ContentService = { MimeType: { JSON: "json" }, createTextOutput: (s) => ({ setMimeType() { return this; }, getContent: () => s }) };
  const { doGet, doPost } = new Function("SpreadsheetApp", "LockService", "ContentService", `${code}\nreturn { doGet, doPost };`)(SpreadsheetApp, LockService, ContentService);
  return { sheets, doGet, doPost };
}

const TOKEN = "TestToken123";
const URL = "https://script.google.com/macros/s/AKfycbxTEST_id-1/exec";
const rec = (n, extra = {}) => ({ ...buildRecord({ name: `통화 사람${n}_261203_1218${String(n % 60).padStart(2, "0")}.m4a`, durationSec: 60 + n }), ...extra });
const records = (n) => Array.from({ length: n }, (_, i) => rec(i));

// 구글 서버 흉내: 정상 / CORS 차단(응답은 못 읽지만 서버는 처리) / 이상한 응답
function makeFetch(env, mode = "ok") {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, mode: opts.mode || "cors" });
    if (mode === "html") return { text: async () => "<html>Sign in</html>" };
    const out = env.doPost({ postData: { contents: opts.body } }).getContent();
    if (opts.mode === "no-cors") return {};
    if (mode === "cors-blocked") throw new TypeError("Failed to fetch"); // 서버는 처리했지만 브라우저가 응답을 막음
    return { text: async () => out };
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}
// CORS 차단 흉내는 '첫 요청은 처리되고 TypeError'가 되어야 하므로 별도 구현
function makeBlockedFetch(env) {
  const calls = [];
  const f = async (url, opts) => {
    calls.push(opts.mode || "cors");
    env.doPost({ postData: { contents: opts.body } }); // 서버는 받아서 처리
    if (opts.mode === "no-cors") return {};
    throw new TypeError("Failed to fetch");
  };
  f.calls = calls;
  return f;
}

test("Apps Script: 새 시트 만들고 기록, 앞자리 0·날짜 문자열 보존", async () => {
  const env = makeEnv(appsScriptCode(TOKEN));
  const recs = records(2).map((r, i) => ({ ...r, phone: i ? "" : "010-1234-5678" }));
  const r = await sendToSheet({ url: URL, token: TOKEN, records: recs, fetchImpl: makeFetch(env) });
  assert.deepEqual(r, { added: 2, updated: 0, unconfirmed: 0 });
  const sh = env.sheets.get("통화대장");
  assert.equal(sh.frozen.rows, 1);
  assert.equal(sh.frozen.cols, 2);
  assert.equal(sh.grid[0][0], "날짜");
  assert.equal(sh.getLastRow(), 3);
  const flat = JSON.stringify(sh.grid);
  assert.ok(!flat.includes("autoConvertedToNumber"), "숫자로 자동 변환된 칸이 있으면 앞자리 0이 사라진다");
  assert.equal(sh.grid[1][5], "010-1234-5678");
});

test("Apps Script: 같은 통화를 다시 보내면 중복 없이 갱신, 수정 내용 반영", async () => {
  const env = makeEnv(appsScriptCode(TOKEN));
  const f = makeFetch(env);
  const recs = records(3);
  await sendToSheet({ url: URL, token: TOKEN, records: recs, fetchImpl: f });
  const again = await sendToSheet({ url: URL, token: TOKEN, records: recs, fetchImpl: f });
  assert.deepEqual(again, { added: 0, updated: 3, unconfirmed: 0 });
  assert.equal(env.sheets.get("통화대장").getLastRow(), 4);
  recs[1] = { ...recs[1], headline: "수정된 요약" };
  await sendToSheet({ url: URL, token: TOKEN, records: [recs[1], rec(99)], fetchImpl: f });
  const sh = env.sheets.get("통화대장");
  assert.equal(sh.getLastRow(), 5, "수정 1건은 갱신, 새 1건은 추가");
  assert.equal(sh.grid[2][4], "수정된 요약");
});

test("Apps Script: 잘못된 토큰·열 구성 변경은 거부", async () => {
  const env = makeEnv(appsScriptCode(TOKEN));
  await assert.rejects(sendToSheet({ url: URL, token: "틀린토큰", records: records(1), fetchImpl: makeFetch(env) }), /토큰이 맞지 않습니다/);
  assert.equal(env.sheets.size, 0, "거부되면 시트를 만들지도 않는다");
  await sendToSheet({ url: URL, token: TOKEN, records: records(1), fetchImpl: makeFetch(env) });
  env.sheets.get("통화대장").grid[0][3] = "달라진 열 이름";
  await assert.rejects(sendToSheet({ url: URL, token: TOKEN, records: records(1), fetchImpl: makeFetch(env) }), /열 구성이 앱과 다릅니다/);
});

test("전송: 150건씩 나눠 보내고 시트 행 수가 넘쳐도(1000행 초과) 확장", async () => {
  const env = makeEnv(appsScriptCode(TOKEN));
  const f = makeFetch(env);
  const r = await sendToSheet({ url: URL, token: TOKEN, records: records(1200), fetchImpl: f });
  assert.equal(r.added, 1200);
  assert.equal(f.calls.length, 8);
  assert.equal(env.sheets.get("통화대장").getLastRow(), 1201);
});

test("전송: CORS로 응답을 못 읽어도 한 번 더 보내 반영(중복 없음), 미확인으로 표시", async () => {
  const env = makeEnv(appsScriptCode(TOKEN));
  const f = makeBlockedFetch(env);
  const r = await sendToSheet({ url: URL, token: TOKEN, records: records(3), fetchImpl: f });
  assert.deepEqual(r, { added: 0, updated: 0, unconfirmed: 3 });
  assert.deepEqual(f.calls, ["cors", "no-cors"]);
  assert.equal(env.sheets.get("통화대장").getLastRow(), 4, "두 번 처리됐어도 같은 통화는 갱신이라 3줄뿐");
});

test("전송: 로그인 화면 같은 JSON 아닌 응답은 원인을 안내", async () => {
  const env = makeEnv(appsScriptCode(TOKEN));
  await assert.rejects(sendToSheet({ url: URL, token: TOKEN, records: records(1), fetchImpl: makeFetch(env, "html") }), /모든 사용자/);
});

test("전송: 인터넷이 없으면 네트워크 오류로 안내", async () => {
  const offline = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(sendToSheet({ url: URL, token: TOKEN, records: records(1), fetchImpl: offline }), /네트워크/);
});

test("주소 검증: 구글 Apps Script 웹 앱 주소만 허용", async () => {
  assert.equal(isValidSheetUrl("https://script.google.com/macros/s/AKfycbx_abc-123/exec"), true);
  assert.equal(isValidSheetUrl("https://script.google.com/a/macros/example.com/s/AKfycbx_abc/exec"), true);
  for (const bad of ["http://script.google.com/macros/s/AKfy/exec", "https://evil.example.com/macros/s/AKfy/exec", "https://script.google.com/macros/s/AKfy/dev",
    "https://script.google.com.evil.com/macros/s/AKfy/exec", "https://script.google.com/macros/s/AKfy/exec?x=1", "", null])
    assert.equal(isValidSheetUrl(bad), false, String(bad));
  let called = false;
  await assert.rejects(sendToSheet({ url: "https://evil.example.com/x", token: TOKEN, records: records(1), fetchImpl: async () => { called = true; } }), /주소가 올바르지 않습니다/);
  assert.equal(called, false, "잘못된 주소로는 요청 자체를 보내지 않아야 함");
});

test("토큰 생성·스크립트 코드에 토큰 안전하게 삽입", () => {
  const t = makeToken();
  assert.equal(t.length, 24);
  assert.match(t, /^[A-Za-z0-9]+$/);
  assert.notEqual(makeToken(), makeToken());
  const code = appsScriptCode('a"b\\c');
  assert.ok(code.includes('const TOKEN = "a\\"b\\\\c";'));
  assert.doesNotThrow(() => makeEnv(code), "토큰에 특수문자가 있어도 스크립트 문법이 깨지지 않아야 함");
});
